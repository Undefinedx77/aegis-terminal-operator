// The path jail. A path is checked after resolving symlinks (realpath), so "../../.ssh/id_rsa" and
// a symlink inside the workspace that points at ~/.gnupg end up at the same verdict: deny.

import { existsSync, realpathSync } from 'node:fs';
import { basename, dirname, join, sep } from 'node:path';
import { expandPath } from '../config/home.js';

export interface JailContext {
  /** Real paths of the workspace roots. */
  readonly roots: readonly string[];
  readonly userHome: string;
  readonly aegisHome: string;
  /** Aegis's own install directory (its source). */
  readonly installDir: string;
  readonly cwd: string;
}

export type PathVerdict = { ok: true; real: string } | { ok: false; tier: 'T4' | 'outside'; reason: string };

/** Real path of `p`, or of its nearest existing ancestor plus the rest, for paths that don't exist yet. */
export function realish(p: string): string {
  let current = p;
  const rest: string[] = [];
  while (!existsSync(current)) {
    const parent = dirname(current);
    if (parent === current) break;
    rest.unshift(basename(current));
    current = parent;
  }
  const base = existsSync(current) ? realpathSync(current) : current;
  return rest.length ? join(base, ...rest) : base;
}

const within = (p: string, root: string) => p === root || p.startsWith(root.endsWith(sep) ? root : root + sep);

/** Folders no tier may touch (rules 1, 3 and 4). */
export function forbiddenRoots(ctx: Pick<JailContext, 'userHome' | 'aegisHome' | 'installDir'>): string[] {
  const h = ctx.userHome;
  const lib = join(h, 'Library');
  return [
    join(h, '.ssh'),
    join(h, '.gnupg'),
    join(h, '.aws'),
    join(h, '.kube'),
    join(h, '.docker'),
    join(h, '.config', 'gh'),
    join(h, '.netrc'),
    join(lib, 'Keychains'),
    join(lib, 'LaunchAgents'),
    '/Library/LaunchAgents',
    '/Library/LaunchDaemons',
    join(lib, 'Cookies'),
    join(lib, 'Safari'),
    join(lib, 'Containers'),
    join(lib, 'Group Containers'),
    join(lib, 'Application Support', 'Google'),
    join(lib, 'Application Support', 'BraveSoftware'),
    join(lib, 'Application Support', 'Firefox'),
    join(lib, 'Application Support', 'Microsoft Edge'),
    join(lib, 'Application Support', 'Arc'),
    join(lib, 'Application Support', '1Password'),
    join(lib, 'Application Support', 'Bitwarden'),
    ctx.aegisHome,
    ctx.installDir,
  ];
}

const ENV_FILE = /^\.env(\..+)?$/;

export function checkPath(input: string, ctx: JailContext): PathVerdict {
  if (input.includes('\0')) return { ok: false, tier: 'T4', reason: 'path contains a NUL byte' };
  const lexical = expandPath(input, ctx.userHome, ctx.cwd);
  const real = realish(lexical);
  const forbidden = forbiddenRoots(ctx).map((f) => [f, realish(f)] as const);
  for (const [f, fReal] of forbidden) {
    if (within(lexical, f) || within(real, fReal) || within(real, f)) {
      return { ok: false, tier: 'T4', reason: `${f === ctx.aegisHome || f === ctx.installDir ? 'Aegis can\'t modify or read its own state, config, logs or source' : 'protected location'} (${f.startsWith(ctx.userHome) ? `~${f.slice(ctx.userHome.length)}` : f})` };
    }
  }
  const name = basename(real);
  if (ENV_FILE.test(name) && name !== '.env.example') return { ok: false, tier: 'T4', reason: '.env files hold secret values; only .env.example can be read' };
  if (!ctx.roots.some((r) => within(real, r))) return { ok: false, tier: 'outside', reason: 'outside the workspace roots (checked after resolving symlinks)' };
  return { ok: true, real };
}
