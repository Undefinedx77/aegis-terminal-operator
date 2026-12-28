import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { aegisPaths, expandPath } from '../../src/config/home.js';
import { KeychainError, readKeychainRef } from '../../src/config/keychain.js';
import { ConfigError, loadConfig, loadDenylist } from '../../src/config/load.js';
import { ConfigSchema, PolicySchema } from '../../src/config/schema.js';
import { baseConfig, fakeMachine, writeConfig, type Machine } from '../helpers.js';

let m: Machine;
beforeEach(() => {
  m = fakeMachine();
});
afterEach(() => m.cleanup());

describe('paths', () => {
  it('uses AEGIS_HOME when set, else ~/.aegis', () => {
    expect(aegisPaths({ HOME: '/h' }).home).toBe('/h/.aegis');
    expect(aegisPaths({ HOME: '/h', AEGIS_HOME: '/x/a' }).configFile).toBe('/x/a/config/config.json');
    expect(aegisPaths({ HOME: 'relative' }).userHome).not.toBe('relative');
    expect(expandPath('~', '/h', '/b')).toBe('/h');
    expect(expandPath('~/x', '/h', '/b')).toBe('/h/x');
    expect(expandPath('x', '/h', '/b')).toBe('/b/x');
  });
});

describe('schema', () => {
  const minimal = { workspaceRoots: ['~/w'], providers: { local: { kind: 'llamacpp', baseUrl: 'http://127.0.0.1:8080/v1', model: 'm' } } };
  it('fills safe defaults: delegates off, voice off, budgets set', () => {
    const c = ConfigSchema.parse(minimal);
    expect(c.delegates.claudeCode.enabled).toBe(false);
    expect(c.delegates.claudeCode.allowedTools).toEqual(['Read', 'Grep', 'Glob']);
    expect(c.voice.enabled).toBe(false);
    expect(c.budgets).toEqual({ maxSteps: 20, maxMinutes: 10, maxTokens: 20000, maxDelegationsPerTask: 2 });
  });
  it('refuses a non-loopback local server, key values, unknown keys and enabled voice', () => {
    const bad = (patch: Record<string, unknown>) => ConfigSchema.safeParse({ ...minimal, ...patch }).success;
    expect(bad({ providers: { local: { kind: 'llamacpp', baseUrl: 'http://192.168.1.5:8080/v1', model: 'm' } } })).toBe(false);
    expect(bad({ providers: { ...minimal.providers, gemini: { kind: 'gemini', enabled: true, apiKeyRef: 'AIzaSyFakeValue', model: 'x' } } })).toBe(false);
    expect(bad({ providers: { ...minimal.providers, gemini: { kind: 'gemini', enabled: true, apiKeyRef: 'keychain:k' } } })).toBe(false);
    expect(bad({ voice: { enabled: true } })).toBe(false);
    expect(bad({ apiKey: 'x' })).toBe(false);
    expect(PolicySchema.safeParse({ allowHosts: ['https://x.example.com'] }).success).toBe(false);
    expect(PolicySchema.safeParse({ allowHosts: ['*.example.com'] }).success).toBe(false);
    expect(PolicySchema.parse({})).toEqual({ allowHosts: [], loopbackPorts: [], sessionAllow: true });
  });
});

describe('loadConfig', () => {
  it('loads a valid config with the default policy', () => {
    writeConfig(m, baseConfig(m));
    expect(loadConfig(m.paths).policy).toEqual({ allowHosts: [], loopbackPorts: [], sessionAllow: true });
  });
  it('refuses workspace roots that are /, the home folder, or contain protected locations (CR-04)', () => {
    for (const [roots, pattern] of [
      [['/'], /workspaceRoots: \/ is too broad/],
      [['~'], /workspaceRoots: ~ is too broad/],
      [[m.home], /workspaceRoots: ~ is too broad/],
      [[join(m.home, '.config')], /~\/\.config contains protected locations \(~\/\.config\/gh/],
      [[join(m.home, 'Library')], /~\/Library contains protected locations/],
    ] as const) {
      writeConfig(m, baseConfig(m, { workspaceRoots: roots }));
      expect(() => loadConfig(m.paths), roots.join()).toThrow(pattern);
    }
    writeConfig(m, baseConfig(m, { workspaceRoots: [join(m.home, 'work')] }));
    expect(loadConfig(m.paths).config.workspaceRoots).toEqual([join(m.home, 'work')]);
  });
  it('accepts loopback ports in policy.json and rejects bad ones', () => {
    expect(PolicySchema.parse({ loopbackPorts: [3000, 5678] }).loopbackPorts).toEqual([3000, 5678]);
    for (const bad of [[0], [70000], [1.5], ['3000']]) expect(PolicySchema.safeParse({ loopbackPorts: bad }).success).toBe(false);
  });
  it('lists every problem: missing file', () => {
    expect(() => loadConfig(m.paths)).toThrow(/config.json not found .*examples\/config.example.json/);
  });
  it('refuses config readable by other users', () => {
    writeConfig(m, baseConfig(m));
    chmodSync(m.paths.configFile, 0o644);
    chmodSync(m.paths.config, 0o755);
    try {
      loadConfig(m.paths);
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(ConfigError);
      expect((e as ConfigError).problems).toHaveLength(2);
      expect((e as ConfigError).problems[0]).toMatch(/run chmod 700/);
    }
  });
  it('reports bad JSON and schema problems with their path', () => {
    writeConfig(m, { workspaceRoots: [] }, { allowHosts: ['NOPE'] });
    expect(() => loadConfig(m.paths)).toThrow(/workspaceRoots: .*\n.*providers|policy.json: allowHosts.0/);
    writeFileSync(m.paths.configFile, '{', { mode: 0o600 });
    expect(() => loadConfig(m.paths)).toThrow(/config.json: not valid JSON/);
  });
  it('reads the denylist from the file and SCAN_DENYLIST, skipping comments and blanks', () => {
    mkdirSync(m.paths.config, { recursive: true });
    writeFileSync(m.paths.denylistFile, '# private terms\nalpha\n\n beta \n');
    expect(loadDenylist(m.paths, { SCAN_DENYLIST: 'gamma,,delta' })).toEqual(['alpha', 'beta', 'gamma', 'delta']);
    expect(loadDenylist(aegisPaths({ HOME: join(m.root, 'nobody') }), {})).toEqual([]);
  });
});

describe('keychain', () => {
  it('runs /usr/bin/security with the entry name and returns the value without its newline', async () => {
    const calls: string[][] = [];
    const v = await readKeychainRef('keychain:aegis-gemini', async (file, args) => {
      calls.push([file, ...args]);
      return 'value\n';
    });
    expect(v).toBe('value');
    expect(calls).toEqual([['/usr/bin/security', 'find-generic-password', '-s', 'aegis-gemini', '-w']]);
  });
  it('refuses bad references and reports missing or empty entries', async () => {
    await expect(readKeychainRef('env:KEY', async () => 'x')).rejects.toBeInstanceOf(KeychainError);
    await expect(readKeychainRef('keychain:a b', async () => 'x')).rejects.toThrow(/keychain:<entry-name>/);
    await expect(readKeychainRef('keychain:k', async () => Promise.reject(new Error('no')))).rejects.toThrow('no keychain entry named "k"');
    await expect(readKeychainRef('keychain:k', async () => '\n')).rejects.toThrow('is empty');
  });
});
