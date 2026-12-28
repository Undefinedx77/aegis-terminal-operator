import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { isToolName, toArgv, TOOL_NAMES } from '../../src/policy/actions.js';
import { classifyCommand, hardenArgv, namesEnvFile, T4_COMMANDS } from '../../src/policy/commands.js';
import { argvKey, decide, type PolicyContext } from '../../src/policy/engine.js';
import { checkUrl } from '../../src/policy/network.js';
import { checkPath, forbiddenRoots, realish } from '../../src/policy/paths.js';
import { TIERS, verdictFor } from '../../src/policy/tiers.js';
import { fakeMachine, testSession, type Machine } from '../helpers.js';

let m: Machine;
let ctx: PolicyContext;
beforeEach(() => {
  m = fakeMachine();
  ctx = testSession(m, []).session.policyContext;
});
afterEach(() => m.cleanup());

describe('verdictFor (every input)', () => {
  it('maps each tier and session flag to exactly one verdict; T3 and T4 never allow', () => {
    const table = TIERS.flatMap((tier) => [false, true].map((sessionAllowed) => `${tier}/${sessionAllowed}:${verdictFor({ tier, sessionAllowed })}`));
    expect(table).toEqual(['T0/false:allow', 'T0/true:allow', 'T1/false:confirm', 'T1/true:confirm', 'T2/false:confirm', 'T2/true:allow', 'T3/false:confirm', 'T3/true:confirm', 'T4/false:deny', 'T4/true:deny']);
  });
});

describe('checkPath', () => {
  it('allows workspace paths and resolves relative ones against cwd', () => {
    expect(checkPath('README.md', ctx)).toEqual({ ok: true, real: join(m.ws, 'README.md') });
    expect(checkPath('not/yet/there.txt', ctx)).toEqual({ ok: true, real: join(m.ws, 'not/yet/there.txt') });
  });
  it('denies outside the roots as "outside", protected folders and NUL bytes as T4', () => {
    expect(checkPath('/etc/hosts', ctx)).toMatchObject({ ok: false, tier: 'outside' });
    expect(checkPath('~/.aws/credentials', ctx)).toMatchObject({ ok: false, tier: 'T4', reason: 'protected location (~/.aws)' });
    expect(checkPath('a\0b', ctx)).toMatchObject({ ok: false, tier: 'T4' });
    expect(checkPath('~/.aegis/config/config.json', ctx).ok).toBe(false);
  });
  it('lists every protected root and resolves non-existent tails', () => {
    const roots = forbiddenRoots(ctx);
    expect(roots).toContain(join(m.home, 'Library', 'Keychains'));
    expect(roots).toContain(ctx.installDir);
    expect(roots).toHaveLength(24);
    expect(realish(join(m.ws, 'a', 'b'))).toBe(join(m.ws, 'a', 'b'));
    expect(realish('/definitely-not-here-aegis/x')).toBe('/definitely-not-here-aegis/x');
  });
});

describe('classifyCommand', () => {
  const c = (...argv: string[]) => classifyCommand(argv, ctx);
  it('tiers the allowlist', () => {
    expect(c('git', 'status')).toEqual({ ok: true, tier: 'T0', reason: 'git status is read-only' });
    expect(c('git', 'log', '--oneline')).toMatchObject({ ok: true, tier: 'T0' });
    expect(c('git', 'commit', '-m', 'x')).toMatchObject({ ok: true, tier: 'T2' });
    expect(c('npm', 'test')).toMatchObject({ ok: true, tier: 'T2' });
    expect(c('npm', 'run', 'lint')).toMatchObject({ ok: true, tier: 'T2' });
    expect(c('npm', 'run', '--silent', 'rdi', '--', 'x.csv')).toMatchObject({ ok: true, tier: 'T2', reason: 'npm run rdi' });
    expect(c('node', 'scripts/x.mjs')).toMatchObject({ ok: true, tier: 'T2' });
    expect(c('rg', 'TODO')).toMatchObject({ ok: true, tier: 'T2' });
    expect(c('gitleaks', 'detect')).toMatchObject({ ok: true, tier: 'T2' });
  });
  it('denies the rest', () => {
    expect(c('')).toMatchObject({ ok: false, tier: 'T4' });
    expect(c('git')).toMatchObject({ ok: false, reason: expect.stringMatching(/global options/) });
    expect(c('git', 'rebase')).toMatchObject({ ok: false, tier: 'T2' });
    expect(c('npm', 'install', 'left-pad')).toMatchObject({ ok: false });
    expect(c('npm', 'run', 'x;y')).toMatchObject({ ok: false, tier: 'T4' });
    expect(c('node')).toMatchObject({ ok: false });
    expect(c('node', 'x.ts')).toMatchObject({ ok: false });
    expect(c('python3', 'x.py')).toMatchObject({ ok: false, reason: 'python3 is not on the allowlist' });
    for (const cmd of T4_COMMANDS) expect(c(cmd).tier, cmd).toBe('T4');
  });
  it('checks path-like arguments, including --flag=value', () => {
    expect(c('rg', 'x', '--ignore-file=/etc/passwd')).toMatchObject({ ok: false, tier: 'T2' });
    expect(c('rg', 'x', './sub')).toMatchObject({ ok: true });
  });
  it('spots .env names anywhere in an argument', () => {
    expect(['.env', 'HEAD:.env', 'a/.env.local', '--file=.env.production'].map(namesEnvFile)).toEqual([true, true, true, true]);
    expect(['.env.example', 'env', '.envrc', 'dotenv'].map(namesEnvFile)).toEqual([false, false, false, false]);
  });
  it('hardens what actually runs', () => {
    expect(hardenArgv(['rg', 'x'])).toEqual(['rg', '--glob=!.env', '--glob=!.env.*', 'x']);
    expect(hardenArgv(['git', 'diff', 'a'])).toEqual(['git', '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', '-c', 'core.pager=cat', 'diff', '--no-ext-diff', '--no-textconv', 'a']);
    expect(hardenArgv(['git', 'status'])).toEqual(['git', '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', '-c', 'core.pager=cat', 'status']);
    expect(hardenArgv(['git'])).toEqual(['git']);
    expect(hardenArgv(['npm', 'test'])).toEqual(['npm', 'test']);
  });
});

describe('checkUrl', () => {
  it('allows loopback over http(s) and allowlisted hosts over https only', () => {
    expect(checkUrl('http://127.0.0.1:8080/v1', []).ok).toBe(true);
    expect(checkUrl('http://localhost/x', []).ok).toBe(true);
    expect(checkUrl('ftp://127.0.0.1/x', [])).toEqual({ ok: false, reason: 'only http(s) is allowed' });
    expect(checkUrl('https://docs.example.com/a', ['docs.example.com']).ok).toBe(true);
    expect(checkUrl('https://DOCS.example.com/a', ['docs.example.com']).ok).toBe(true);
    expect(checkUrl('nope', [])).toEqual({ ok: false, reason: 'not a valid URL' });
    expect(checkUrl('https://a:b@docs.example.com', ['docs.example.com'])).toEqual({ ok: false, reason: 'URLs with credentials are not allowed' });
  });
});

describe('decide', () => {
  it('covers each tool', () => {
    expect(decide('read', { path: 'README.md' }, ctx)).toEqual({ tier: 'T0', verdict: 'allow', reason: 'read inside the workspace' });
    expect(decide('search', { query: 'x' }, ctx)).toMatchObject({ verdict: 'allow' });
    expect(decide('list', { path: '/etc' }, ctx)).toMatchObject({ verdict: 'deny', tier: 'T0' });
    expect(decide('write', { path: 'x.md', content: '' }, ctx)).toMatchObject({ verdict: 'confirm', tier: 'T1' });
    expect(decide('write', { path: '/etc/x', content: '' }, ctx)).toMatchObject({ verdict: 'deny', tier: 'T1' });
    expect(decide('trash', { path: 'README.md' }, ctx)).toMatchObject({ verdict: 'confirm', tier: 'T1' });
    expect(decide('exec', { argv: ['git', 'status'] }, ctx)).toMatchObject({ verdict: 'allow', tier: 'T0' });
    expect(decide('exec', { argv: ['npm', 'test'], cwd: '/etc' }, ctx)).toMatchObject({ verdict: 'deny', reason: expect.stringMatching(/^working folder/) });
    expect(decide('exec', { argv: ['npm', 'test'], cwd: '~/.ssh' }, ctx)).toMatchObject({ verdict: 'deny', tier: 'T4' });
    expect(decide('delegate', { to: 'claude', prompt: 'x', cwd: m.ws }, ctx)).toMatchObject({ verdict: 'confirm', tier: 'T3' });
    expect(decide('delegate', { to: 'gemini', prompt: 'x', cwd: m.ws }, ctx)).toMatchObject({ verdict: 'deny', reason: expect.stringMatching(/only be delegated/) });
    expect(decide('delegate', { to: 'gemini', prompt: 'x', cwd: m.pub }, ctx)).toMatchObject({ verdict: 'confirm' });
    expect(decide('delegate', { to: 'claude', prompt: 'x', cwd: '/etc' }, ctx)).toMatchObject({ verdict: 'deny', tier: 'T3' });
    expect(decide('delegate', { to: 'claude', prompt: 'x', cwd: '~/.ssh' }, ctx)).toMatchObject({ verdict: 'deny', tier: 'T4' });
  });
  it('rejects invalid arguments and unknown tools as T4', () => {
    expect(decide('read', { path: 'x', extra: 1 }, ctx)).toMatchObject({ verdict: 'deny', tier: 'T4', reason: expect.stringMatching(/^invalid arguments for read/) });
    expect(decide('read', null, ctx)).toMatchObject({ verdict: 'deny', tier: 'T4' });
    expect(decide('x'.repeat(200), {}, ctx).reason).toHaveLength(`unknown tool ""`.length + 64);
  });
  it('honors a session allow for that exact T2 argv only', () => {
    const argv = ['npm', 'test'];
    const withSession = { ...ctx, sessionAllowed: new Set([argvKey(argv)]) };
    expect(decide('exec', { argv }, withSession)).toMatchObject({ verdict: 'allow', tier: 'T2' });
    expect(decide('exec', { argv: ['npm', 'run', 'lint'] }, withSession)).toMatchObject({ verdict: 'confirm' });
    expect(decide('exec', { argv: ['git', 'push'] }, { ...ctx, sessionAllowed: new Set([argvKey(['git', 'push'])]) })).toMatchObject({ verdict: 'deny' });
  });
  it('a delegate folder reached through a symlink still counts as that folder', () => {
    mkdirSync(join(m.ws, 'deep'), { recursive: true });
    symlinkSync(join(m.ws, 'deep'), join(m.ws, 'link'));
    writeFileSync(join(m.ws, 'deep', 'f'), '');
    expect(decide('delegate', { to: 'claude', prompt: 'x', cwd: join(m.ws, 'link') }, ctx)).toMatchObject({ verdict: 'confirm' });
  });
});

describe('actions', () => {
  it('names the tools and splits a command string on whitespace', () => {
    expect(TOOL_NAMES).toHaveLength(8);
    expect(isToolName('read')).toBe(true);
    expect(isToolName('shell')).toBe(false);
    expect(toArgv({ command: '  git   status ' })).toEqual(['git', 'status']);
    expect(toArgv({ argv: ['a b'] })).toEqual(['a b']);
  });
});
