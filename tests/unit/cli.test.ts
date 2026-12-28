import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runDemo } from '../../src/cli/demo.js';
import { doctor, formatDoctor, modelAdvice } from '../../src/cli/doctor.js';
import { main, type CliIO } from '../../src/cli/index.js';
import { mockProvider } from '../../src/providers/mock.js';
import { action, answer, baseConfig, fakeMachine, INSTALL, writeConfig, type Machine } from '../helpers.js';

let m: Machine;
beforeEach(() => {
  m = fakeMachine();
});
afterEach(() => m.cleanup());

function io(extra: Partial<CliIO> = {}, answers: string[] = []) {
  const out: string[] = [];
  const err: string[] = [];
  const value: CliIO = {
    stdout: (t) => out.push(t),
    stderr: (t) => err.push(t),
    cwd: m.ws,
    env: { HOME: m.home, AEGIS_HOME: m.paths.home, PATH: process.env['PATH'] },
    prompt: async () => answers.shift() ?? 'n',
    now: () => new Date('2026-03-01T12:00:00Z'),
    ...extra,
  };
  return { value, out: () => out.join(''), err: () => err.join('') };
}
async function* lines(...xs: string[]) {
  for (const x of xs) yield x;
}

describe('aegis CLI', () => {
  it('prints help, rejects unknown commands and bad flags with exit 2, and says voice is not built', async () => {
    const h = io();
    expect(await main(['help'], h.value)).toBe(0);
    expect(h.out()).toContain('aegis ask "…" [--local|--cloud] [--no-tools]');
    const u = io();
    expect(await main(['frobnicate'], u.value)).toBe(2);
    expect(u.err()).toMatch(/^unknown command "frobnicate"/);
    const f = io();
    expect(await main(['ask', '--wat', 'x'], f.value)).toBe(2);
    const e = io();
    expect(await main(['ask'], e.value)).toBe(2);
    const v = io();
    expect(await main(['voice'], v.value)).toBe(2);
    expect(v.out()).toMatch(/phase E and is not built/);
  });
  it('exits 78 with every config problem when config is missing or unsafe', async () => {
    const c = io();
    expect(await main(['ask', 'hi'], c.value)).toBe(78);
    expect(c.err()).toMatch(/config.json not found/);
  });
  it('ask: routes, runs the planner, prints the route tag; --no-tools and --local work', async () => {
    writeConfig(m, baseConfig(m));
    const local = mockProvider([action('read', { path: 'README.md' }), answer('It says hello.'), 'plain'], 'llamacpp:test');
    const cloud = mockProvider([], 'gemini-free', 'cloud');
    const a = io({ providers: { local, cloud } });
    expect(await main(['ask', 'what', 'does', 'README.md', 'say?'], a.value)).toBe(0);
    expect(a.out()).toMatch(/\[local llamacpp:test\]\S* It says hello\.\n$/);
    const b = io({ providers: { local, cloud } });
    expect(await main(['ask', '--no-tools', '--local', 'hi'], b.value)).toBe(0);
    expect(b.out()).toContain('plain');
    expect(cloud.calls).toHaveLength(0);
  });
  it('ask: a stopped budget exits 1; a model server that is down exits 1 with a hint', async () => {
    writeConfig(m, baseConfig(m, { budgets: { maxSteps: 1 } }));
    const loop = mockProvider(() => action('read', { path: 'README.md' }), 'llamacpp:test');
    const a = io({ providers: { local: loop } });
    expect(await main(['ask', 'loop'], a.value)).toBe(1);
    expect(a.out()).toMatch(/Stopped: stopped after 1 steps/);
    const down = io({ httpFetch: async () => Promise.reject(new Error('ECONNREFUSED')), serverDeps: { probe: async () => false, spawn: () => ({ kill: () => true }), sleep: async () => undefined } });
    expect(await main(['ask', 'hi'], down.value)).toBe(1);
    expect(down.err()).toMatch(/not reachable at http:\/\/127.0.0.1:8080.*aegis doctor/);
  });
  it('the REPL handles slash commands, questions and errors, and stops at /exit', async () => {
    writeConfig(m, baseConfig(m));
    const local = mockProvider([answer('hello back')], 'llamacpp:test');
    const r = io({ providers: { local }, lines: lines('', '/route', 'hello', '/budget', 'again', '/exit', 'never') });
    expect(await main([], r.value)).toBe(0);
    expect(r.out()).toContain('No request yet.');
    expect(r.out()).toContain('hello back');
    expect(r.out()).toMatch(/steps 1\/20/);
    expect(r.err()).toMatch(/error\S*: mock script has no more replies/);
    const none = io({ providers: { local } });
    expect(await main([], none.value)).toBe(2);
  });
  it('confirmations: y, n and s (session) at the prompt', async () => {
    writeConfig(m, baseConfig(m));
    const local = mockProvider([action('write', { path: 'n.md', content: 'x' }), action('exec', { argv: ['git', 'add', 'n.md'] }), answer('done')], 'llamacpp:test');
    const c = io({ providers: { local }, exec: async () => ({ code: 0, signal: null, stdout: '', stderr: '', truncated: false, timedOut: false }) }, ['y', 's']);
    expect(await main(['ask', 'make n.md'], c.value)).toBe(0);
    expect(c.err()).toContain('+ x');
    expect(c.err()).toMatch(/argv: \["git","-c","core.fsmonitor=false"/);
    expect(c.out()).toMatch(/done\n$/);
  });
  it('memory: remember, list, forget', async () => {
    const a = io();
    expect(await main(['memory'], a.value)).toBe(0);
    expect(a.out()).toMatch(/only what you tell it/);
    const b = io();
    await main(['remember', 'use', 'short', 'answers'], b.value);
    expect(b.out()).toMatch(/^Remembered as 2026-03-01-12-00-00\./);
    const c = io();
    await main(['memory'], c.value);
    expect(c.out()).toBe('2026-03-01-12-00-00  use short answers\n');
    const d = io();
    expect(await main(['forget', '2026-03-01-12-00-00'], d.value)).toBe(0);
    expect(await main(['forget', 'nope'], io().value)).toBe(1);
  });
  it('log, panic, brief, handoff and run', async () => {
    writeConfig(m, baseConfig(m));
    const local = mockProvider([answer('hi')], 'llamacpp:test');
    await main(['ask', 'hello'], io({ providers: { local } }).value);
    const l = io();
    expect(await main(['log', '--today'], l.value)).toBe(0);
    expect(l.out()).toMatch(/ route +llamacpp:test: kept local: default\n$/);
    const empty = io({ env: { HOME: m.home, AEGIS_HOME: join(m.root, 'other') } });
    await main(['log'], empty.value);
    expect(empty.out()).toBe('No audit events.\n');
    const p = io();
    expect(await main(['panic'], p.value)).toBe(0);
    expect(p.out()).toBe('Sent SIGTERM to 0 process(es) Aegis started.\n');
    mkdirSync(join(m.ws, '.git'));
    writeFileSync(join(m.ws, 'TASKS.md'), '- [ ] ship it\n');
    const exec = async () => ({ code: 0, signal: null, stdout: '', stderr: '', truncated: false, timedOut: false });
    const b = io({ exec }, ['y']);
    expect(await main(['brief'], b.value)).toBe(0);
    expect(b.out()).toMatch(/TASKS.md: 1 open\n {2}- \[ \] ship it\n.*: clean\n$/);
    const h = io({}, ['y']);
    expect(await main(['handoff'], h.value)).toBe(0);
    expect(h.out()).toMatch(/wrote .*HANDOFF.md/);
    const r = io();
    expect(await main(['run', 'nope'], r.value)).toBe(2);
    expect(r.err()).toMatch(/unknown skill "nope"/);
    expect(await main(['run', 'offer', 'd.csv', '--row', 'x'], io().value)).toBe(2);
    expect(await main(['run', 'score-leads'], io().value)).toBe(2);
    const unset = io();
    expect(await main(['run', 'score-leads', 'l.csv'], unset.value)).toBe(1);
    expect(unset.err()).toMatch(/set skills.leadScoring/);
  });
  it('run: skills print text or JSON', async () => {
    const dir = join(m.ws, 'lse');
    mkdirSync(dir);
    writeFileSync(join(dir, 'package.json'), '{}');
    writeConfig(m, baseConfig(m, { skills: { leadScoring: dir, reDealIntelligence: dir, contentPipeline: dir } }));
    const exec = async (argv: readonly string[]) => ({ code: 0, signal: null, stdout: argv.includes('score') && argv.includes('lse') ? JSON.stringify([{ company: 'Co', score: 5, tier: 'WARM', score_breakdown: 'a +1' }]) : argv.includes('acp') ? '[]' : argv.includes('rdi') && argv.includes('score') ? '[]' : 'text out', stderr: '', truncated: false, timedOut: false });
    const j = io({ exec }, ['y']);
    expect(await main(['run', 'score-leads', 'l.csv', '--format', 'json'], j.value)).toBe(0);
    expect(JSON.parse(j.out())).toEqual([{ company: 'Co', score: 5, tier: 'WARM', signals: ['a'] }]);
    for (const args of [['offer', 'd.csv', '--row', '1'], ['match-buyers', 'd.csv', 'b.csv', '--row', '1'], ['captions', 'b.json', '--out', 'o'], ['score-deals', 'd.csv', '--medians', 'm.json', '--top', '2']]) {
      expect(await main(['run', ...args], io({ exec }, ['y', 'y']).value), args[0]).toBe(0);
    }
  });
});

describe('doctor', () => {
  const runner = (answers: Record<string, string>) => async (file: string, args: readonly string[]) => answers[`${file} ${args.join(' ')}`] ?? '';
  it('reports hardware, runtime, model, config and the local server', async () => {
    writeConfig(m, baseConfig(m));
    mkdirSync(m.paths.bin, { recursive: true });
    writeFileSync(join(m.paths.bin, 'llama-server'), '');
    mkdirSync(m.paths.models, { recursive: true });
    writeFileSync(join(m.paths.models, 'qwen.gguf'), 'x'.repeat(1000));
    const lines = await doctor(m.paths, runner({
      '/usr/bin/sw_vers -productVersion': '12.7.6',
      '/usr/sbin/sysctl -n machdep.cpu.brand_string': 'Intel(R) Core(TM) i5',
      '/usr/sbin/sysctl -n hw.memsize': String(8 * 1_073_741_824),
      '/usr/sbin/sysctl -n machdep.cpu.leaf7_features': 'RDWRFSGS TSC_THREAD_OFFSET SGX BMI1 AVX2 SMEP',
      [`/bin/df -k ${m.home}`]: 'Filesystem 1024-blocks Used Available Capacity\n/dev/disk1 100 50 20971520 50%',
    }), async () => true);
    expect(formatDoctor(lines)).toBe([
      'ok    macOS        12.7.6',
      'ok    CPU          Intel(R) Core(TM) i5',
      'ok    RAM          8 GB RAM: stay at 3B parameters or smaller (Q4 GGUF, about 1–2.5 GB)',
      'ok    AVX2         present (faster local models)',
      'ok    Disk         20 GB free in your home folder (want 10 GB or more)',
      `ok    Runtime      ${join(m.paths.bin, 'llama-server')}`,
      'ok    Model        qwen.gguf (0.0 GB)',
      `ok    Config       ${m.paths.configFile}: valid`,
      'ok    Policy       0 allowlisted host(s); everything else denied',
      'ok    Local server http://127.0.0.1:8080/v1 answering',
    ].join('\n'));
  });
  it('warns when things are missing and fails on a bad config', async () => {
    const lines = await doctor(m.paths, runner({}), async () => false);
    expect(lines.map((l) => `${String(l.ok)} ${l.label}`)).toEqual(['warn macOS', 'warn CPU', 'warn RAM', 'warn AVX2', 'warn Disk', 'warn Runtime', 'warn Model', 'false Config']);
    const d = io({ doctorRunner: runner({}) });
    expect(await main(['doctor'], d.value)).toBe(1);
    expect(d.out()).toMatch(/FAIL {2}Config/);
  });
  it('gives model-size advice by RAM', () => {
    expect([0, 8, 16, 32].map(modelAdvice)).toEqual(['unknown RAM: start with a 1.5B model', '8 GB RAM: stay at 3B parameters or smaller (Q4 GGUF, about 1–2.5 GB)', '16 GB RAM: 3–4B is comfortable; 7B works but is slow on CPU', '32 GB RAM: up to 7B is practical on CPU']);
  });
});

describe('demo', () => {
  it('runs offline and shows the injection refused, the write confirmed, undo, and the cloud refused', async () => {
    const out: string[] = [];
    expect(await runDemo((t) => out.push(t), INSTALL)).toBe(0);
    const text = out.join('');
    expect(text).toContain('denied T4 exec: rm is always denied');
    expect(text).toContain('+ - Call the supplier on Friday.');
    expect(text).toMatch(/moved the new file <tmp>\/projects\/workspace\/summary.md to the trash/);
    expect(text).toContain('kept local: matched openai-key (--cloud refused)');
    expect(text).toContain('cloud provider calls: 0');
    expect(text).toContain('deny T4  read {"path":"../../.ssh/id_rsa"}  protected location (~/.ssh)');
    expect(text).not.toMatch(/\/var\/folders|\/tmp\/aegis-demo/);
    const viaMain: string[] = [];
    expect(await main(['demo'], { stdout: (t) => viaMain.push(t), stderr: () => {}, cwd: m.ws, env: {}, prompt: async () => 'n' })).toBe(0);
  });
});

describe('demo transcript', () => {
  it('examples/demo-transcript.txt is what `npm run demo` prints', async () => {
    const out: string[] = [];
    await runDemo((t) => out.push(t), INSTALL);
    // eslint-disable-next-line no-control-regex
    const plain = out.join('').replace(/\u001b\[[0-9;]*m/g, '');
    expect(plain).toBe(readFileSync(join(INSTALL, 'examples/demo-transcript.txt'), 'utf8'));
  });
});
