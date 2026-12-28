// Load config.json and policy.json once, at startup, and stop with every problem listed.
// Refuses files that other users can read or write: Aegis's config decides what it may do.

import { existsSync, readFileSync, statSync } from 'node:fs';
import type { z } from 'zod';
import { expandPath, type AegisPaths } from './home.js';
import { realish, workspaceRootProblems } from '../policy/paths.js';
import { ConfigSchema, PolicySchema, type Config, type Policy } from './schema.js';

export class ConfigError extends Error {
  override readonly name = 'ConfigError';
  constructor(readonly problems: readonly string[]) {
    super(`aegis config is not usable:\n  - ${problems.join('\n  - ')}`);
  }
}

function permissionProblems(path: string, kind: 'dir' | 'file'): string[] {
  const mode = statSync(path).mode & 0o777;
  if (mode & 0o077) return [`${kind === 'dir' ? 'folder' : 'file'} ${path} is accessible to other users (mode ${mode.toString(8)}); run chmod ${kind === 'dir' ? '700' : '600'} on it`];
  return [];
}

function readJson<S extends z.ZodType>(path: string, schema: S, label: string, problems: string[]): z.output<S> | undefined {
  if (!existsSync(path)) {
    problems.push(`${label} not found at ${path}. Start from examples/${label.replace('.json', '.example.json')} (see docs/SETUP-MACOS-12.md)`);
    return undefined;
  }
  problems.push(...permissionProblems(path, 'file'));
  let json: unknown;
  try {
    json = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    problems.push(`${label}: not valid JSON`);
    return undefined;
  }
  const parsed = schema.safeParse(json);
  if (!parsed.success) {
    problems.push(...parsed.error.issues.map((i) => `${label}: ${i.path.join('.') || '(root)'}: ${i.message}`));
    return undefined;
  }
  return parsed.data;
}

export function loadConfig(paths: AegisPaths): { config: Config; policy: Policy } {
  const problems: string[] = [];
  if (existsSync(paths.config)) problems.push(...permissionProblems(paths.config, 'dir'));
  const config = readJson(paths.configFile, ConfigSchema, 'config.json', problems);
  const policy = existsSync(paths.policyFile) ? readJson(paths.policyFile, PolicySchema, 'policy.json', problems) : PolicySchema.parse({});
  if (config) problems.push(...workspaceRootProblems(config.workspaceRoots.map((r) => realish(expandPath(r, paths.userHome, paths.userHome))), { userHome: paths.userHome, aegisHome: paths.home }));
  if (problems.length || !config || !policy) throw new ConfigError(problems);
  return { config, policy };
}

/** Private terms for the router, one per line, from config/denylist.txt and SCAN_DENYLIST. Never logged. */
export function loadDenylist(paths: AegisPaths, env: Readonly<Record<string, string | undefined>>): string[] {
  const fromFile = existsSync(paths.denylistFile) ? readFileSync(paths.denylistFile, 'utf8').split('\n') : [];
  return [...fromFile, ...(env['SCAN_DENYLIST'] ?? '').split(',')].map((t) => t.trim()).filter((t) => t !== '' && !t.startsWith('#'));
}
