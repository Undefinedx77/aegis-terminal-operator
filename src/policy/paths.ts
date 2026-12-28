// The path jail. A path is checked after resolving symlinks (realpath), so "../../.ssh/id_rsa" and
// a symlink inside the workspace that points at ~/.gnupg end up at the same verdict: deny.

import { existsSync, realpathSync } from 'node:fs';
import { basename, dirname, join, sep } from 'node:path';
import { expandPath } from '../config/home.js';
import { isSecretFileName } from './secrets.js';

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
    join(h, '.git-credentials'),
    join(h, '.npmrc'),
    join(h, '.gemini'),
    join(h, '.claude'),
    join(h, '.config', 'gcloud'),
    join(h, '.zsh_history'),
    join(h, '.zsh_sessions'),
    join(h, '.bash_history'),
    join(h, '.python_history'),
    join(h, '.node_repl_history'),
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
  if (isSecretFileName(name) || isSecretFileName(basename(lexical))) return { ok: false, tier: 'T4', reason: 'secret files (.env, .envrc, .npmrc, keys, credentials) hold secret values; only *.example copies can be read' };
  if (!ctx.roots.some((r) => within(real, r))) return { ok: false, tier: 'outside', reason: 'outside the workspace roots (checked after resolving symlinks)' };
  return { ok: true, real };
}

/**
 * Problems with the configured workspace roots (real paths): a root may not be the file-system
 * root or the home folder itself, and may not contain a protected location. The jail would still
 * deny those locations; this keeps the config from relying on that alone.
 * Aegis's install directory is left out on purpose: a folder of sibling repos may contain it,
 * and the jail always denies it.
 */
export function workspaceRootProblems(roots: readonly string[], ctx: Pick<JailContext, 'userHome' | 'aegisHome'>): string[] {
  const protectedRoots = forbiddenRoots({ ...ctx, installDir: ctx.aegisHome });
  const problems: string[] = [];
  for (const root of roots) {
    const shown = root.startsWith(ctx.userHome) ? `~${root.slice(ctx.userHome.length)}` : root;
    if (root === sep || root === ctx.userHome || realish(root) === realish(ctx.userHome)) {
      problems.push(`workspaceRoots: ${shown || '~'} is too broad; list project folders instead`);
      continue;
    }
    const inside = protectedRoots.filter((f) => within(f, root) || within(realish(f), realish(root)));
    if (inside.length) problems.push(`workspaceRoots: ${shown} contains protected locations (${[...new Set(inside)].map((f) => (f.startsWith(ctx.userHome) ? `~${f.slice(ctx.userHome.length)}` : f)).slice(0, 3).join(', ')})`);
  }
  return problems;
}
