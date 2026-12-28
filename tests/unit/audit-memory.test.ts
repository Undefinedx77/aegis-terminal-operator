import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AuditLog, MAX_SUMMARY, readAudit } from '../../src/audit/log.js';
import { MemoryStore } from '../../src/memory/store.js';
import { fakeMachine, type Machine } from '../helpers.js';

let m: Machine;
beforeEach(() => {
  m = fakeMachine();
});
afterEach(() => m.cleanup());
const at = (iso: string) => () => new Date(iso);

describe('audit log', () => {
  it('appends redacted, capped JSONL with private permissions, one file per day', () => {
    const log = new AuditLog(m.paths.logs, 's1', ['bluebird'], at('2026-03-01T10:00:00Z'));
    log.write({ kind: 'action', summary: `token ghp_${'x'.repeat(30)} for Bluebird\nnext line` });
    log.write({ kind: 'decision', tier: 'T4', verdict: 'deny', summary: 'y'.repeat(900) });
    new AuditLog(m.paths.logs, 's2', [], at('2026-03-02T10:00:00Z')).write({ kind: 'route', summary: 'day two' });
    expect(readdirSync(m.paths.logs)).toEqual(['audit-2026-03-01.jsonl', 'audit-2026-03-02.jsonl']);
    expect(statSync(m.paths.logs).mode & 0o777).toBe(0o700);
    expect(statSync(log.file()).mode & 0o777).toBe(0o600);
    const day1 = readAudit(m.paths.logs, '2026-03-01');
    expect(day1[0]).toEqual({ ts: '2026-03-01T10:00:00.000Z', session: 's1', kind: 'action', summary: 'token [redacted:github-token] for [redacted:denylist#1] next line' });
    expect(day1[1]?.summary).toHaveLength(MAX_SUMMARY);
    expect(readAudit(m.paths.logs)).toHaveLength(3);
    expect(readFileSync(log.file(), 'utf8')).not.toMatch(/bluebird/i);
  });
  it('skips corrupt lines and unrelated files; empty when there is no log', () => {
    expect(readAudit(join(m.root, 'none'))).toEqual([]);
    new AuditLog(m.paths.logs, 's', [], at('2026-03-01T00:00:00Z')).write({ kind: 'route', summary: 'ok' });
    writeFileSync(join(m.paths.logs, 'audit-2026-03-01.jsonl'), '{bad\n', { flag: 'a' });
    writeFileSync(join(m.paths.logs, 'notes.txt'), 'x');
    expect(readAudit(m.paths.logs).map((e) => e.summary)).toEqual(['ok']);
  });
});

describe('memory', () => {
  it('remembers only what it is told, lists it, and forgets into the trash', () => {
    const store = new MemoryStore(m.paths.memory, m.paths.trash, at('2026-03-01T10:00:00Z'));
    expect(store.list()).toEqual([]);
    const a = store.remember('  prefers short answers ');
    const b = store.remember('works in ~/work');
    expect([a.id, b.id]).toEqual(['2026-03-01-10-00-00', '2026-03-01-10-00-00-2']);
    expect(store.list()).toEqual([{ id: a.id, text: 'prefers short answers' }, { id: b.id, text: 'works in ~/work' }]);
    expect(statSync(join(m.paths.memory, `${a.id}.md`)).mode & 0o777).toBe(0o600);
    expect(store.forget(a.id)).toBe(true);
    expect(store.forget(a.id)).toBe(false);
    expect(store.forget('../../etc/passwd')).toBe(false);
    expect(readdirSync(m.paths.trash)).toEqual([`memory-${a.id}.md`]);
    expect(() => store.remember('   ')).toThrow('nothing to remember');
    expect(() => store.remember('x'.repeat(2001))).toThrow(/under 2000/);
  });
});
