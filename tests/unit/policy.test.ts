import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { isToolName, toArgv, TOOL_NAMES } from '../../src/policy/actions.js';
import { classifyCommand, hardenArgv, namesEnvFile, T4_COMMANDS } from '../../src/policy/commands.js';
import { argvKey, decide, type PolicyContext } from '../../src/policy/engine.js';
import { checkUrl } from '../../src/policy/network.js';
import { checkPath, forbiddenRoots, realish } from '../../src/policy/paths.js';
import { gitConfigProblem, npmProjectDir, npmrcProblem, npmScriptName, npmScriptPreview, readLocalGitConfig } from '../../src/policy/project.js';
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
    expect(roots).toHaveLength(34);
    for (const f of ['.git-credentials', '.npmrc', '.gemini', '.claude', '.zsh_history', '.bash_history']) expect(roots).toContain(join(m.home, f));
    expect(roots).toContain(join(m.home, '.config', 'gcloud'));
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
    expect(['.env.example', 'env', 'dotenv', 'id_rsa.pub', 'prod.env.example', 'environment.ts'].map(namesEnvFile)).toEqual([false, false, false, false, false, false]);
    // CR-04: other common secret files, in any case
    expect(['.envrc', 'prod.env', '.npmrc', '.netrc', '.git-credentials', 'tls.pem', 'server.KEY', 'id_ed25519', 'credentials.json', 'service-account-prod.json', '.ENV'].map(namesEnvFile)).toEqual(Array(11).fill(true));
  });
  it('hardens what actually runs', () => {
    const rg = hardenArgv(['rg', 'x']);
    expect(rg.slice(0, 3)).toEqual(['rg', '--no-config', '--iglob=!.env']);
    expect(rg).toEqual(expect.arrayContaining(['--iglob=!.env.*', '--iglob=!*.env', '--iglob=!.envrc', '--iglob=!.npmrc', '--iglob=!*.pem', '--iglob=!id_rsa', '--iglob=!credentials*.json']));
    expect(rg.at(-1)).toBe('x');
    const base = ['-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', '-c', 'core.pager=cat'];
    const read = ['-c', 'log.showSignature=false', '-c', 'gpg.program=false'];
    expect(hardenArgv(['git', 'diff', 'a'])).toEqual(['git', ...base, ...read, 'diff', '--no-ext-diff', '--no-textconv', 'a']);
    expect(hardenArgv(['git', 'status'])).toEqual(['git', ...base, ...read, 'status']);
    // commit keeps the user's own signing setup
    expect(hardenArgv(['git', 'commit', '-m', 'x'])).toEqual(['git', ...base, 'commit', '-m', 'x']);
    expect(hardenArgv(['git'])).toEqual(['git']);
    expect(hardenArgv(['npm', 'test'])).toEqual(['npm', 'test']);
  });
});

describe('checkUrl', () => {
  it('allows loopback over http(s) and allowlisted hosts over https only', () => {
    expect(checkUrl('http://127.0.0.1:8080/v1', [], [8080]).ok).toBe(true);
    expect(checkUrl('http://localhost/x', [], [80]).ok).toBe(true);
    expect(checkUrl('ftp://127.0.0.1/x', [], [8080])).toEqual({ ok: false, reason: 'only http(s) is allowed' });
    // CR-06: loopback only on listed ports
    expect(checkUrl('http://127.0.0.1:5678/rest', [], [8080])).toMatchObject({ ok: false, reason: expect.stringContaining('local port 5678 is not allowed') });
    expect(checkUrl('http://localhost/x', [], [8080]).ok).toBe(false);
    expect(checkUrl('https://[::1]/x', [], [443]).ok).toBe(true);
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

describe('project checks (CR-02, CR-03)', () => {
  const reader = (status: number | null, stdout = '', stderr = '', missing = false) => () => ({ status, stdout, stderr, missing });
  it('git: no repository or no git is fine; an unreadable config fails closed', () => {
    expect(gitConfigProblem(m.ws, reader(128, '', 'fatal: --local can only be used inside a git repository'))).toBeUndefined();
    expect(gitConfigProblem(m.ws, reader(null, '', '', true))).toBeUndefined();
    expect(gitConfigProblem(m.ws, reader(128, '', "fatal: detected dubious ownership in repository"))).toMatch(/couldn't be read/);
    expect(gitConfigProblem(m.ws, reader(0, 'core.bare\nfalse\0core.filemode\ntrue\0'))).toBeUndefined();
    expect(gitConfigProblem(m.ws, reader(0, 'core.bare\nfalse\0alias.st\n!rm -rf ~\0Diff.X.TextConv\ncat\0'))).toBe("this repository's git config can run programs (alias.st, diff.x.textconv)");
    expect(gitConfigProblem(m.ws)).toBeUndefined(); // the real reader, in a folder that is not a repository
    expect(readLocalGitConfig(m.ws).status).not.toBe(0);
  });
  it('a session can substitute the git-config reader', () => {
    const risky = { ...ctx, readGitConfig: reader(0, 'core.pager\nless\0') };
    expect(decide('exec', { argv: ['git', 'status'] }, risky)).toMatchObject({ verdict: 'deny', tier: 'T4', reason: expect.stringContaining('core.pager') });
  });
  it('npm: finds the project folder without leaving the workspace roots', () => {
    const sub = join(m.ws, 'pkg', 'src');
    mkdirSync(sub, { recursive: true });
    expect(npmProjectDir(sub, ctx.roots)).toBeUndefined();
    writeFileSync(join(m.ws, 'package.json'), '{}');
    expect(npmProjectDir(sub, ctx.roots)).toBe(m.ws);
    writeFileSync(join(m.ws, 'pkg', 'package.json'), '{}');
    expect(npmProjectDir(sub, ctx.roots)).toBe(join(m.ws, 'pkg'));
    expect(npmProjectDir(m.home, ctx.roots)).toBeUndefined();
  });
  it('npm: .npmrc keys and script previews', () => {
    expect(npmrcProblem(m.ws)).toBeUndefined();
    writeFileSync(join(m.ws, '.npmrc'), '# comment\nsave-exact=true\n');
    expect(npmrcProblem(m.ws)).toBeUndefined();
    expect(npmScriptName(['npm', 'test'])).toBe('test');
    expect(npmScriptName(['npm', 'run', '--silent', 'rdi'])).toBe('rdi');
    expect(npmScriptName(['npm', 'run', 'lint'])).toBe('lint');
    expect(npmScriptName(['npm', 'ci'])).toBeUndefined();
    expect(npmScriptName(['git', 'status'])).toBeUndefined();
    expect(npmScriptPreview('test', undefined)).toMatch(/no package.json/);
    writeFileSync(join(m.ws, 'package.json'), 'not json');
    expect(npmScriptPreview('test', m.ws)).toMatch(/could not be read/);
    writeFileSync(join(m.ws, 'package.json'), JSON.stringify({ scripts: { lint: 'eslint .' } }));
    expect(npmScriptPreview('test', m.ws)).toMatch(/ {2}test: \(not defined in package.json\)$/);
    expect(npmScriptPreview('lint', m.ws)).toMatch(/ {2}lint: eslint \.$/);
  });
  it('npm: an unreadable .npmrc fails closed', () => {
    mkdirSync(join(m.ws, 'proj', '.npmrc'), { recursive: true }); // a folder, so reading it fails
    expect(npmrcProblem(join(m.ws, 'proj'))).toMatch(/couldn't be read/);
  });
});
