#!/usr/bin/env node
// aegis: a local-first AI operator for the terminal. `main` takes its IO as arguments so tests
// run it in-process.

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { readAudit } from '../audit/log.js';
import { aegisPaths, type AegisPaths } from '../config/home.js';
import { readKeychainRef, type RunFile } from '../config/keychain.js';
import { ConfigError, loadConfig, loadDenylist } from '../config/load.js';
import type { Config } from '../config/schema.js';
import { ChildRegistry } from '../core/children.js';
import { Session, SkillDenied, type ConfirmAnswer, type SessionIO } from '../core/session.js';
import { MemoryStore } from '../memory/store.js';
import { geminiProvider } from '../providers/gemini.js';
import { llamacppProvider } from '../providers/llamacpp.js';
import { ProviderError, type HttpFetch, type Provider } from '../providers/provider.js';
import { ensureLocalServer, realServerDeps, type ServerDeps, type ServerState } from '../providers/server.js';
import * as skills from '../skills/registry.js';
import type { runCommand } from '../tools/exec.js';
import type { FetchLike } from '../tools/fetch.js';
import { runDemo } from './demo.js';
import { doctor, formatDoctor, type Runner } from './doctor.js';
import { bad, routeTag } from './render.js';

export interface CliIO {
  readonly stdout: (t: string) => void;
  readonly stderr: (t: string) => void;
  readonly cwd: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  /** Ask the user one question; resolves with their answer. */
  readonly prompt: (question: string) => Promise<string>;
  /** Lines for the REPL. */
  readonly lines?: AsyncIterable<string>;
  /** Ends the REPL's line source (Ctrl-C at an empty prompt). */
  readonly closeInput?: () => void;
  readonly providers?: { local: Provider; cloud?: Provider };
  readonly httpFetch?: HttpFetch;
  readonly fetch?: FetchLike;
  readonly exec?: typeof runCommand;
  readonly doctorRunner?: Runner;
  readonly keychainRun?: RunFile;
  /** How llama-server is probed and started (tests pass a fake). */
  readonly serverDeps?: ServerDeps;
  readonly now?: () => Date;
}

export const INSTALL_DIR = resolve(dirname(fileURLToPath(import.meta.url)), existsSync(join(dirname(fileURLToPath(import.meta.url)), '../../package.json')) ? '../..' : '../../..');

const HELP = `aegis: a local-first AI operator for the terminal

  aegis                         interactive session
  aegis ask "…" [--local|--cloud] [--no-tools]
  aegis run <skill> [args]      score-deals <file> [--medians F] [--buyers F] · offer <file> --row N
                                match-buyers <deals> <buyers> --row N · score-leads <file> [--rubric R]
                                captions <briefs.json> [--out DIR]  (mock provider; writes DIR, default ./aegis-captions)
  aegis brief                   open tasks and git status across the workspace roots
  aegis handoff                 write HANDOFF.md from today's audit log (scanner runs first)
  aegis doctor                  hardware, runtime, model, config and policy checks
  aegis log [--today]           read the audit log
  aegis remember "…" | memory | forget <id>
  aegis panic                   stop every process Aegis started
  aegis demo                    scripted session on the mock provider (no model, no network)

In a session: /local /cloud /tools off /route /budget /undo /exit
State lives in ~/.aegis (or AEGIS_HOME). See docs/SETUP-MACOS-12.md.
`;

class UsageError extends Error {
  override readonly name = 'UsageError';
}

function confirmer(io: CliIO): SessionIO['confirm'] {
  // Confirmation screens go to stderr so stdout carries only results (--format json stays valid).
  return async (title, preview, allowSession): Promise<ConfirmAnswer> => {
    io.stderr(`\n${title}\n${preview}\n`);
    const a = (await io.prompt(`Allow? [y/N${allowSession ? '/s = this exact command for this session' : ''}] `)).trim().toLowerCase();
    if (a === 'y' || a === 'yes') return 'yes';
    if (allowSession && a === 's') return 'session';
    return 'no';
  };
}

function makeProviders(config: Config, io: CliIO): { local: Provider; cloud?: Provider } {
  if (io.providers) return io.providers;
  const local = llamacppProvider(config.providers.local.baseUrl, config.providers.local.model, io.httpFetch);
  const g = config.providers.gemini;
  if (!g?.enabled || !g.model) return { local };
  return { local, cloud: geminiProvider(g.model, () => readKeychainRef(g.apiKeyRef, io.keychainRun), io.httpFetch) };
}

/**
 * Start llama-server for this command if it is not already running, unless the providers were
 * injected (tests, the demo). Returns how to stop it again.
 */
async function withLocalServer(io: CliIO, paths: AegisPaths, config: Config): Promise<ServerState | undefined> {
  if (io.providers) return undefined;
  const deps = io.serverDeps ?? /* c8 ignore next */ realServerDeps(new ChildRegistry(join(paths.run, 'children.json')));
  const state = await ensureLocalServer(paths, config.providers.local.baseUrl, config.providers.local.model, deps);
  if (state.status === 'started') io.stderr(`started llama-server on 127.0.0.1 with ${state.model}; it stops when this command ends\n`);
  if (state.status === 'unavailable') io.stderr(`local model not started: ${state.reason} (see aegis doctor)\n`);
  return state;
}

function openSession(io: CliIO, paths: AegisPaths): { session: Session; config: Config; denylist: string[] } {
  const { config, policy } = loadConfig(paths);
  const denylist = loadDenylist(paths, io.env);
  const session = new Session({
    paths,
    config,
    policy,
    denylist,
    providers: makeProviders(config, io),
    io: { out: io.stdout, err: io.stderr, confirm: confirmer(io) },
    env: io.env,
    cwd: io.cwd,
    installDir: INSTALL_DIR,
    ...(io.fetch ? { fetch: io.fetch } : { fetch: globalThis.fetch as unknown as FetchLike }),
    ...(io.exec ? { exec: io.exec } : {}),
    ...(io.now ? { now: io.now } : {}),
  });
  return { session, config, denylist };
}

async function repl(io: CliIO, session: Session): Promise<number> {
  if (!io.lines) throw new UsageError('no input for an interactive session');
  let current: AbortController | undefined;
  // Ctrl-C cancels the running task (and its child processes); at an empty prompt it exits.
  const onSigint = () => {
    if (current) {
      current.abort();
      io.stderr('\ncancelled\n');
    } else io.closeInput?.();
  };
  process.on('SIGINT', onSigint);
  try {
    io.stdout('Aegis. Requests stay local unless you say /cloud. /exit to leave.\n');
    for await (const raw of io.lines) {
      const line = raw.trim();
      if (!line) continue;
      if (line.startsWith('/')) {
        const out = session.slash(line);
        if (out === undefined) break;
        io.stdout(`${out}\n`);
        continue;
      }
      current = new AbortController();
      try {
        const r = await session.ask(line, {}, current.signal);
        io.stdout(`${routeTag(r.route)} ${r.answer}\n`);
      } catch (error) {
        io.stderr(`${bad('error')}: ${(error as Error).message}\n`);
      } finally {
        current = undefined;
      }
    }
    return 0;
  } finally {
    process.off('SIGINT', onSigint);
  }
}

async function runSkill(io: CliIO, paths: AegisPaths, name: string | undefined, rest: string[]): Promise<number> {
  const { values, positionals } = parseArgs({ args: rest, allowPositionals: true, strict: true, options: { medians: { type: 'string' }, buyers: { type: 'string' }, row: { type: 'string' }, rubric: { type: 'string' }, top: { type: 'string' }, out: { type: 'string' }, format: { type: 'string', default: 'text' } } });
  const { session, config, denylist } = openSession(io, paths);
  const ctx: skills.SkillContext = { session, config, userHome: paths.userHome, cwd: io.cwd, denylist, logsDir: paths.logs, ...(io.now ? { now: io.now } : {}) };
  const row = () => {
    const n = Number(values.row);
    if (!Number.isInteger(n) || n < 1) throw new UsageError('--row must be a whole number from 1');
    return n;
  };
  const need = (i: number, what: string) => {
    const v = positionals[i];
    if (!v) throw new UsageError(`missing ${what}`);
    return v;
  };
  let out: skills.SkillOutput;
  switch (name) {
    case 'score-deals':
      out = await skills.scoreDeals(ctx, need(0, 'deals file'), { ...(values.medians ? { medians: values.medians } : {}), ...(values.buyers ? { buyers: values.buyers } : {}), ...(values.top ? { top: Number(values.top) } : {}) });
      break;
    case 'offer':
      out = await skills.offer(ctx, need(0, 'deals file'), row());
      break;
    case 'match-buyers':
      out = await skills.matchBuyers(ctx, need(0, 'deals file'), need(1, 'buyers file'), row());
      break;
    case 'score-leads':
      out = await skills.scoreLeads(ctx, need(0, 'leads file'), values.rubric);
      break;
    case 'captions':
      out = await skills.captions(ctx, need(0, 'briefs file'), values.out ?? 'aegis-captions');
      break;
    default:
      throw new UsageError(`unknown skill "${name ?? ''}". Skills: score-deals, offer, match-buyers, score-leads, captions (and aegis brief, aegis handoff)`);
  }
  io.stdout(values.format === 'json' && out.data !== undefined ? `${JSON.stringify(out.data, null, 2)}\n` : `${out.text}\n`);
  return 0;
}

export async function main(argv: readonly string[], io: CliIO): Promise<number> {
  const [command, ...rest] = argv;
  const paths = aegisPaths(io.env);
  try {
    switch (command) {
      case undefined: {
        const { session, config } = openSession(io, paths);
        const server = await withLocalServer(io, paths, config);
        try {
          return await repl(io, session);
        } finally {
          server?.stop();
        }
      }
      case 'ask': {
        const { values, positionals } = parseArgs({ args: rest, allowPositionals: true, strict: true, options: { local: { type: 'boolean' }, cloud: { type: 'boolean' }, 'no-tools': { type: 'boolean' } } });
        const text = positionals.join(' ').trim();
        if (!text) throw new UsageError('aegis ask needs a question');
        const { session, config } = openSession(io, paths);
        if (values['no-tools']) session.toolsEnabled = false;
        const controller = new AbortController();
        const onSigint = () => controller.abort();
        process.once('SIGINT', onSigint);
        const server = await withLocalServer(io, paths, config);
        try {
          const r = await session.ask(text, { ...(values.local ? { local: true } : {}), ...(values.cloud ? { cloud: true } : {}) }, controller.signal);
          io.stdout(`${routeTag(r.route)} ${r.answer}\n`);
          return r.stoppedBy ? 1 : 0;
        } finally {
          process.off('SIGINT', onSigint);
          server?.stop();
        }
      }
      case 'run':
        return await runSkill(io, paths, rest[0], rest.slice(1));
      case 'brief': {
        const { session, config, denylist } = openSession(io, paths);
        const roots = session.policyContext.roots;
        const repos = roots.flatMap((r) => (existsSync(join(r, '.git')) ? [r] : []));
        const tasks = roots.map((r) => join(r, 'TASKS.md')).filter((f) => existsSync(f));
        const out = await skills.brief({ session, config, userHome: paths.userHome, cwd: io.cwd, denylist, logsDir: paths.logs }, repos, tasks, (p) => readFileSync(p, 'utf8'));
        io.stdout(`${out.text}\n`);
        return 0;
      }
      case 'handoff': {
        const { session, config, denylist } = openSession(io, paths);
        const out = await skills.handoff({ session, config, userHome: paths.userHome, cwd: io.cwd, denylist, logsDir: paths.logs, ...(io.now ? { now: io.now } : {}) }, join(io.cwd, 'HANDOFF.md'));
        io.stdout(`${out.text}\n`);
        return 0;
      }
      case 'doctor': {
        const lines = await doctor(paths, io.doctorRunner);
        io.stdout(`${formatDoctor(lines)}\n`);
        return lines.some((l) => l.ok === false) ? 1 : 0;
      }
      case 'log': {
        const { values } = parseArgs({ args: rest, strict: true, options: { today: { type: 'boolean' } } });
        const day = values.today ? (io.now ?? (() => new Date()))().toISOString().slice(0, 10) : undefined;
        const events = readAudit(paths.logs, day);
        io.stdout(events.map((e) => `${e.ts}  ${e.session}  ${e.kind.padEnd(8)} ${e.tier ?? '  '} ${(e.verdict ?? '').padEnd(12)} ${e.summary}`).join('\n') + (events.length ? '\n' : 'No audit events.\n'));
        return 0;
      }
      case 'remember': {
        const m = new MemoryStore(paths.memory, paths.trash, io.now).remember(rest.join(' '));
        io.stdout(`Remembered as ${m.id}. It lives in ${paths.memory}/${m.id}.md.\n`);
        return 0;
      }
      case 'memory': {
        const list = new MemoryStore(paths.memory, paths.trash).list();
        io.stdout(list.length ? `${list.map((m) => `${m.id}  ${m.text}`).join('\n')}\n` : 'No memories. Aegis remembers only what you tell it to.\n');
        return 0;
      }
      case 'forget': {
        const id = rest[0] ?? '';
        const ok = new MemoryStore(paths.memory, paths.trash).forget(id);
        io.stdout(ok ? `Forgot ${id} (moved to the Aegis trash).\n` : `No memory ${id}.\n`);
        return ok ? 0 : 1;
      }
      case 'panic': {
        const n = new ChildRegistry(join(paths.run, 'children.json')).panic();
        io.stdout(`Sent SIGTERM to ${n} process(es) Aegis started.\n`);
        return 0;
      }
      case 'demo':
        return await runDemo(io.stdout, INSTALL_DIR);
      case 'voice':
        io.stdout('Voice (push-to-talk) is phase E and is not built.\n');
        return 2;
      case 'help':
      case '--help':
        io.stdout(HELP);
        return 0;
      default:
        throw new UsageError(`unknown command "${command}"\n\n${HELP}`);
    }
  } catch (error) {
    if (error instanceof UsageError || (error instanceof TypeError && 'code' in error && String(error.code).startsWith('ERR_PARSE_ARGS'))) {
      io.stderr(`${error.message}\n`);
      return 2;
    }
    if (error instanceof ConfigError) {
      io.stderr(`${error.message}\n`);
      return 78;
    }
    if (error instanceof ProviderError || error instanceof skills.SkillError || error instanceof SkillDenied) {
      io.stderr(`${error.message}\n`);
      return 1;
    }
    io.stderr(`unexpected error: ${(error as Error).message}\n`);
    return 1;
  }
}

/* c8 ignore start */
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  // Prompts on stderr, results on stdout.
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  let closed = false;
  rl.on('close', () => (closed = true));
  rl.on('SIGINT', () => process.emit('SIGINT'));
  async function* lines(): AsyncGenerator<string> {
    while (!closed) {
      try {
        yield await rl.question('aegis> ');
      } catch {
        return;
      }
    }
  }
  main(process.argv.slice(2), {
    stdout: (t) => process.stdout.write(t),
    stderr: (t) => process.stderr.write(t),
    cwd: process.cwd(),
    env: process.env,
    prompt: (q) => rl.question(q),
    lines: lines(),
    closeInput: () => rl.close(),
  }).then((code) => {
    rl.close();
    process.exitCode = code;
  });
}
/* c8 ignore stop */
