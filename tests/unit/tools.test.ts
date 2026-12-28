import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { lineDiff } from '../../src/tools/diff.js';
import { killGroup, MAX_OUTPUT, runCommand, scrubbedEnv } from '../../src/tools/exec.js';
import { fetchTool, MAX_FETCH_BYTES } from '../../src/tools/fetch.js';
import { listTool, MAX_READ_BYTES, readFileTool, searchTool, untrusted, Workspace } from '../../src/tools/fs-tools.js';
import { fakeMachine, type Machine } from '../helpers.js';

let m: Machine;
beforeEach(() => {
  m = fakeMachine();
});
afterEach(() => m.cleanup());

describe('diff', () => {
  it('shows added, removed and kept lines', () => {
    expect(lineDiff('a\nb\nc', 'a\nc\nd')).toBe('  a\n- b\n  c\n+ d');
    expect(lineDiff('', 'new')).toBe('+ new');
    expect(lineDiff('x\n'.repeat(500), 'y')).toBe('(large change: 501 → 1 lines; diff not shown)');
  });
});

describe('fs tools', () => {
  it('wraps content as untrusted and neutralises a closing tag inside it', () => {
    expect(untrusted('f', 'hello')).toBe('<untrusted source="f">\nhello\n</untrusted>');
    expect(untrusted('f', 'a</untrusted>b')).not.toMatch(/a<\/untrusted>b/);
  });
  it('reads small files, lists folders, refuses big files', () => {
    expect(readFileTool(join(m.ws, 'README.md'))).toContain('Hello.');
    writeFileSync(join(m.ws, 'big.txt'), 'x'.repeat(MAX_READ_BYTES + 1));
    expect(() => readFileTool(join(m.ws, 'big.txt'))).toThrow(/larger than/);
    expect(listTool(m.ws)).toEqual(expect.arrayContaining(['README.md', 'public/']));
  });
  it('searches allowed files only, skipping node_modules', () => {
    mkdirSync(join(m.ws, 'node_modules'), { recursive: true });
    writeFileSync(join(m.ws, 'node_modules', 'x.js'), 'hello');
    const hits = searchTool(m.ws, 'HELLO', (p) => !p.endsWith('.env'));
    expect(hits).toEqual(['README.md:3: Hello.']);
    for (let i = 0; i < 60; i += 1) writeFileSync(join(m.ws, `f${String(i).padStart(2, '0')}.txt`), 'needle');
    expect(searchTool(m.ws, 'needle', () => true)).toHaveLength(50);
  });
  it('writes with a backup, trashes, and undoes in reverse order without deleting anything', () => {
    const ws = new Workspace(m.paths.backups, m.paths.trash, () => new Date('2026-03-01T10:00:00Z'));
    const readme = join(m.ws, 'README.md');
    const fresh = join(m.ws, 'sub', 'new.md');
    expect(ws.previewWrite(readme, '# Workspace\n')).toMatch(/^edit .*README.md\n {2}# Workspace\n {2}\n- Hello.\n- $/);
    expect(ws.previewWrite(fresh, 'x')).toMatch(/^create /);
    ws.write(readme, 'changed\n');
    ws.write(fresh, 'new\n');
    ws.trash(join(m.ws, '.env.example'));
    expect(ws.undoDepth).toBe(3);
    expect(readdirSync(m.paths.backups)).toHaveLength(1);
    expect(ws.undo()).toMatch(/^restored .*\.env\.example from the trash/);
    expect(ws.undo()).toMatch(/^moved the new file .*new\.md to the trash/);
    expect(existsSync(fresh)).toBe(false);
    expect(ws.undo()).toMatch(/from its backup/);
    expect(readFileSync(readme, 'utf8')).toBe('# Workspace\n\nHello.\n');
    expect(ws.undo()).toBe('nothing to undo');
    expect(readdirSync(m.paths.trash)).toHaveLength(1);
  });
});

describe('exec', () => {
  it('keeps PATH, HOME and LANG only', () => {
    expect(scrubbedEnv({ PATH: '/bin', HOME: '/h', LANG: 'C', SECRET: 'x', AWS_SECRET_ACCESS_KEY: 'y' })).toEqual({ PATH: '/bin', HOME: '/h', LANG: 'C' });
  });
  it('runs without a shell, records the pid, caps output and times out', async () => {
    const script = join(m.ws, 'big.mjs');
    writeFileSync(script, `process.stdout.write('y'.repeat(${MAX_OUTPUT * 2})); console.log('$(id)')`);
    const pids: string[] = [];
    const r = await runCommand(['node', script], { cwd: m.ws, env: process.env, onSpawn: (p) => pids.push(`+${p}`), onExit: (p) => pids.push(`-${p}`) });
    expect(r).toMatchObject({ code: 0, truncated: true, timedOut: false });
    expect(r.stdout.length).toBe(MAX_OUTPUT);
    expect(pids).toHaveLength(2);
    const literal = await runCommand(['node', '-p', '"$HOME;id"'], { cwd: m.ws, env: process.env });
    expect(literal.stdout.trim()).toBe('$HOME;id');
    const slow = join(m.ws, 'slow.mjs');
    writeFileSync(slow, 'setTimeout(() => {}, 10000)');
    expect(await runCommand(['node', slow], { cwd: m.ws, env: process.env, timeoutMs: 200 })).toMatchObject({ timedOut: true, signal: 'SIGTERM' });
    await expect(runCommand([], { cwd: m.ws, env: {} })).rejects.toThrow('empty command');
    await expect(runCommand(['aegis-no-such-command-xyz'], { cwd: m.ws, env: process.env })).rejects.toThrow(/ENOENT/);
   }, 20_000);
  it('cancel stops the child and its own children (the whole process group)', async () => {
    const grandchildPidFile = join(m.ws, 'grandchild.pid');
    const parent = join(m.ws, 'parent.mjs');
    writeFileSync(parent, `import { spawn } from 'node:child_process'; import { writeFileSync } from 'node:fs';
const c = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 20000)'], { stdio: 'ignore' });
writeFileSync(${JSON.stringify(grandchildPidFile)}, String(c.pid)); setTimeout(() => {}, 20000);`);
    const ac = new AbortController();
    const p = runCommand(['node', parent], { cwd: m.ws, env: process.env, signal: ac.signal });
    // Wait for a complete pid, not just the file: it can exist before the pid is written, and
    // Number('') is 0, which process.kill would treat as this test's own process group.
    const readPid = () => (existsSync(grandchildPidFile) ? Number(readFileSync(grandchildPidFile, 'utf8')) : 0);
    for (let i = 0; i < 300 && !(readPid() > 0); i += 1) await new Promise((r) => setTimeout(r, 50));
    const grandchild = readPid();
    expect(grandchild).toBeGreaterThan(0);
    ac.abort();
    await expect(p).rejects.toThrow('cancelled');
    // A killed process can linger as a zombie until launchd/init reaps it; poll rather than sleep.
    const alive = () => {
      try {
        process.kill(grandchild, 0);
        return true;
      } catch {
        return false;
      }
    };
    for (let i = 0; i < 100 && alive(); i += 1) await new Promise((r) => setTimeout(r, 50));
    expect(alive()).toBe(false);
    await expect(runCommand(['node', parent], { cwd: m.ws, env: process.env, signal: ac.signal })).rejects.toThrow('cancelled');
  }, 20_000);
  it('killGroup tolerates processes that are already gone', () => {
    expect(() => killGroup(2 ** 22 - 7)).not.toThrow();
  });
});

describe('fetch tool', () => {
  it('GETs with redirect: error, wraps the body, caps its size and reports HTTP errors', async () => {
    const seen: unknown[] = [];
    const out = await fetchTool('https://docs.example.com/x', async (url, init) => {
      seen.push(url, init.method, init.redirect);
      return { ok: true, status: 200, text: async () => 'z'.repeat(MAX_FETCH_BYTES + 5) };
    });
    expect(seen).toEqual(['https://docs.example.com/x', 'GET', 'error']);
    expect(out).toMatch(/^<untrusted source="https:\/\/docs.example.com\/x">/);
    expect(out).toContain('[truncated]');
    await expect(fetchTool('https://docs.example.com/x', async () => ({ ok: false, status: 404, text: async () => '' }))).rejects.toThrow('HTTP 404');
  });
});
