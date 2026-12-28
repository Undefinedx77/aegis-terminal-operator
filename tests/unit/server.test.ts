import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { main } from '../../src/cli/index.js';
import { ChildRegistry } from '../../src/core/children.js';
import { ensureLocalServer, pickModel, serverArgs, type ServerDeps } from '../../src/providers/server.js';
import { baseConfig, fakeMachine, writeConfig, type Machine } from '../helpers.js';

let m: Machine;
beforeEach(() => {
  m = fakeMachine();
});
afterEach(() => m.cleanup());

const BASE = 'http://127.0.0.1:8080/v1';
function fake(upAfter: number) {
  let probes = 0;
  const spawned: string[][] = [];
  const killed: string[] = [];
  const deps: ServerDeps = {
    probe: async () => ++probes > upAfter,
    spawn: (file, args) => {
      spawned.push([file, ...args]);
      return { pid: 4321, kill: (s) => killed.push(s) > 0 };
    },
    sleep: async () => undefined,
    children: new ChildRegistry(join(m.paths.run, 'children.json')),
  };
  return { deps, spawned, killed };
}
const install = (models: string[]) => {
  mkdirSync(m.paths.bin, { recursive: true });
  writeFileSync(join(m.paths.bin, 'llama-server'), '');
  mkdirSync(m.paths.models, { recursive: true });
  for (const f of models) writeFileSync(join(m.paths.models, f), '');
};

describe('llama-server launcher', () => {
  it('leaves a running server alone', async () => {
    const f = fake(0);
    expect((await ensureLocalServer(m.paths, BASE, 'qwen', f.deps)).status).toBe('running');
    expect(f.spawned).toEqual([]);
  });
  it('starts it on 127.0.0.1 with the configured model, records the pid, and stops it', async () => {
    install(['other.gguf', 'qwen2.5-3b-instruct-q4_k_m.gguf']);
    const f = fake(2);
    const s = await ensureLocalServer(m.paths, BASE, 'qwen2.5-3b', f.deps);
    expect(s.status).toBe('started');
    expect(f.spawned).toEqual([[join(m.paths.bin, 'llama-server'), '-m', join(m.paths.models, 'qwen2.5-3b-instruct-q4_k_m.gguf'), '--host', '127.0.0.1', '--port', '8080', '--ctx-size', '4096']]);
    expect(f.deps.children?.list()).toEqual([4321]);
    s.stop();
    expect(f.killed).toEqual(['SIGTERM']);
    expect(f.deps.children?.list()).toEqual([]);
  });
  it('explains why it could not start, and gives up on a server that never answers', async () => {
    expect(await ensureLocalServer(m.paths, BASE, 'q', fake(99).deps)).toMatchObject({ status: 'unavailable', reason: expect.stringMatching(/llama-server not found/) });
    install(['a.gguf', 'b.gguf']);
    expect(await ensureLocalServer(m.paths, BASE, 'q', fake(99).deps)).toMatchObject({ status: 'unavailable', reason: expect.stringMatching(/no model matching "q"/) });
    const f = fake(1_000_000);
    expect(await ensureLocalServer(m.paths, BASE, 'a', f.deps, 2000)).toMatchObject({ status: 'unavailable', reason: 'llama-server did not answer within 2 s' });
    expect(f.killed).toEqual(['SIGTERM']);
  });
  it('picks the only model when none matches by name, and uses the configured port', () => {
    expect(pickModel(join(m.root, 'none'), 'x')).toBeUndefined();
    install(['solo.gguf']);
    expect(pickModel(m.paths.models, 'qwen')).toBe(join(m.paths.models, 'solo.gguf'));
    expect(serverArgs('/m.gguf', 'http://127.0.0.1:9123/v1')).toContain('9123');
    expect(serverArgs('/m.gguf', 'http://localhost/v1')).toContain('8080');
  });
  it('aegis ask starts the server and stops it when the command ends', async () => {
    writeConfig(m, baseConfig(m));
    install(['test-model.gguf']);
    const f = fake(1);
    const err: string[] = [];
    const code = await main(['ask', 'hi'], {
      stdout: () => {},
      stderr: (t) => err.push(t),
      cwd: m.ws,
      env: { HOME: m.home, AEGIS_HOME: m.paths.home },
      prompt: async () => 'n',
      serverDeps: f.deps,
      httpFetch: async () => Promise.reject(new Error('refused')),
    });
    expect(code).toBe(1);
    expect(err[0]).toMatch(/^started llama-server on 127.0.0.1 with .*test-model.gguf/);
    expect(f.killed).toEqual(['SIGTERM']);
    const none = fake(99);
    const err2: string[] = [];
    await main([], { stdout: () => {}, stderr: (t) => err2.push(t), cwd: m.ws, env: { HOME: m.home, AEGIS_HOME: m.paths.home }, prompt: async () => 'n', serverDeps: { ...none.deps, probe: async () => false }, lines: (async function* () {})() });
    expect(err2[0]).toMatch(/^local model not started: no model matching|^local model not started/);
  });
});
