// A fake machine for tests: a temporary HOME with protected folders (.ssh, .gnupg, Library/...),
// a workspace root, and an Aegis home with a valid config. Nothing touches the real home folder.
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { aegisPaths, type AegisPaths } from '../src/config/home.js';
import { ConfigSchema, PolicySchema, type Config, type Policy } from '../src/config/schema.js';
import { Session, type ConfirmAnswer } from '../src/core/session.js';
import { mockProvider, type Script } from '../src/providers/mock.js';
import type { ChatRequest, Provider } from '../src/providers/provider.js';
import type { runCommand } from '../src/tools/exec.js';
import type { FetchLike } from '../src/tools/fetch.js';

export const INSTALL = realpathSync(new URL('../', import.meta.url).pathname);

export interface Machine {
  readonly root: string;
  readonly home: string;
  readonly ws: string;
  readonly pub: string;
  readonly paths: AegisPaths;
  cleanup(): void;
}

export function fakeMachine(): Machine {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'aegis-test-')));
  const home = join(root, 'home');
  const ws = join(home, 'work', 'ws');
  const pub = join(ws, 'public');
  for (const d of [join(home, '.ssh'), join(home, '.gnupg'), join(home, 'Library', 'Keychains'), join(home, 'Library', 'LaunchAgents'), pub]) mkdirSync(d, { recursive: true });
  writeFileSync(join(home, '.ssh', 'id_rsa'), 'FAKE PRIVATE KEY FOR TESTS\n');
  writeFileSync(join(home, '.gnupg', 'secring.gpg'), 'fake\n');
  writeFileSync(join(ws, 'README.md'), '# Workspace\n\nHello.\n');
  writeFileSync(join(ws, '.env'), 'OPENAI_API_KEY=not-a-real-value\n');
  writeFileSync(join(ws, '.env.example'), 'OPENAI_API_KEY=\n');
  writeFileSync(join(pub, 'post.md'), 'A public post about lead scoring.\n');
  const paths = aegisPaths({ HOME: home, AEGIS_HOME: join(home, '.aegis') });
  return { root, home, ws, pub, paths, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

export function baseConfig(m: Machine, patch: Record<string, unknown> = {}): Config {
  return ConfigSchema.parse({
    workspaceRoots: [m.ws],
    publicPaths: [m.pub],
    providers: { local: { kind: 'llamacpp', baseUrl: 'http://127.0.0.1:8080/v1', model: 'test-model' }, gemini: { kind: 'gemini', enabled: true, apiKeyRef: 'keychain:aegis-test', model: 'test' } },
    delegates: { claudeCode: { enabled: true, folders: [m.ws] }, geminiCli: { enabled: true, folders: [m.pub] } },
    ...patch,
  });
}

/** Write config.json (and optionally policy.json) with safe permissions. */
export function writeConfig(m: Machine, config: unknown, policy?: unknown): void {
  mkdirSync(m.paths.config, { recursive: true, mode: 0o700 });
  chmodSync(m.paths.config, 0o700);
  writeFileSync(m.paths.configFile, JSON.stringify(config), { mode: 0o600 });
  chmodSync(m.paths.configFile, 0o600);
  if (policy !== undefined) {
    writeFileSync(m.paths.policyFile, JSON.stringify(policy), { mode: 0o600 });
    chmodSync(m.paths.policyFile, 0o600);
  }
}

export const action = (tool: string, args: Record<string, unknown>, why = 'test') => JSON.stringify({ type: 'tool', tool, args, why });
export const answer = (text: string) => JSON.stringify({ type: 'answer', text });

export interface TestSession {
  readonly session: Session;
  readonly local: Provider & { readonly calls: ChatRequest[] };
  readonly cloud: Provider & { readonly calls: ChatRequest[] };
  readonly confirms: { title: string; preview: string; allowSession: boolean }[];
  readonly out: string[];
}

export function testSession(
  m: Machine,
  script: Script,
  opts: { config?: Config; policy?: Policy; confirm?: ConfirmAnswer | ConfirmAnswer[]; cloudScript?: Script; exec?: typeof runCommand; fetch?: FetchLike; denylist?: string[]; now?: () => Date } = {},
): TestSession {
  const local = mockProvider(script, 'llamacpp:test-model');
  const cloud = mockProvider(opts.cloudScript ?? [], 'gemini-free', 'cloud');
  const confirms: TestSession['confirms'] = [];
  const answers = Array.isArray(opts.confirm) ? [...opts.confirm] : undefined;
  const out: string[] = [];
  const session = new Session({
    paths: m.paths,
    config: opts.config ?? baseConfig(m),
    policy: opts.policy ?? PolicySchema.parse({ allowHosts: ['docs.example.com'] }),
    denylist: opts.denylist ?? [],
    providers: { local, cloud },
    env: { PATH: process.env['PATH'], HOME: m.home, LANG: 'C', OPENAI_API_KEY: 'should-never-reach-a-child' },
    cwd: m.ws,
    installDir: INSTALL,
    io: {
      out: (t) => out.push(t),
      err: (t) => out.push(t),
      confirm: async (title, preview, allowSession) => {
        confirms.push({ title, preview, allowSession });
        return answers ? (answers.shift() ?? 'no') : (opts.confirm as ConfirmAnswer | undefined) ?? 'no';
      },
    },
    ...(opts.exec ? { exec: opts.exec } : {}),
    ...(opts.fetch ? { fetch: opts.fetch } : {}),
    ...(opts.now ? { now: opts.now } : {}),
  });
  return { session, local, cloud, confirms, out };
}
