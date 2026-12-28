// What a project folder itself can make a command do. A folder you receive with its .git
// directory (a zip, a shared folder) or with a .npmrc can make "harmless" commands run programs:
// git through its local config (filter drivers, signature checks, textconv, pagers, aliases),
// npm through script-shell or node-options. These checks read those files without running any
// of them, and the engine denies the command (T4) when they could run something.

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, sep } from 'node:path';

/** -c settings every git command gets (also the second layer behind gitConfigProblem). */
export const GIT_SAFETY: readonly string[] = ['-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', '-c', 'core.pager=cat'];
/** Extra settings for the read-only subcommands. Not for commit, so a user's own commit signing still works. */
export const GIT_READ_SAFETY: readonly string[] = ['-c', 'log.showSignature=false', '-c', 'gpg.program=false'];

/** Local git config keys that can run a program or redirect to one (lower-case, as git lists them). */
const RISKY_GIT_KEY: readonly RegExp[] = [
  /^filter\./, /\.textconv$/, /\.command$/, /\.cmd$/, /^diff\.external$/, /^gpg\./, /\.program$/, /^log\.showsignature$/,
  /^core\.editor$/, /^sequence\.editor$/, /^core\.fsmonitor$/, /^core\.hookspath$/, /^core\.pager$/, /^pager\./, /^alias\./,
  /^core\.sshcommand$/, /^core\.askpass$/, /^core\.gitproxy$/, /^credential\./, /^include\./, /^includeif\./,
];

export type GitConfigReader = (cwd: string) => { status: number | null; stdout: string; stderr: string; missing: boolean };

/** Runs `git config --local --list` with a bare environment, so GIT_DIR or GIT_CONFIG can't redirect it. */
export const readLocalGitConfig: GitConfigReader = (cwd) => {
  const r = spawnSync('git', [...GIT_SAFETY, 'config', '--local', '--includes', '--list', '--null'], {
    cwd,
    env: { PATH: process.env['PATH'] ?? '/usr/bin:/bin', GIT_CONFIG_NOSYSTEM: '1' },
    encoding: 'utf8',
    timeout: 5000,
  });
  const missing = (r.error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT';
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '', missing };
};

/** Why git must not run in `cwd`, or undefined when its local config can't run programs. */
export function gitConfigProblem(cwd: string, read: GitConfigReader = readLocalGitConfig): string | undefined {
  const r = read(cwd);
  if (r.missing) return undefined; // no git: the command itself can't run either
  if (r.status !== 0) {
    if (/inside a git repository|not a git repository/i.test(r.stderr)) return undefined; // not a repository: no local config
    return "this repository's git config couldn't be read, so it can't be checked";
  }
  const keys = r.stdout.split('\0').map((entry) => entry.split('\n', 1)[0]?.toLowerCase() ?? '').filter((k) => k !== '');
  const risky = [...new Set(keys.filter((k) => RISKY_GIT_KEY.some((re) => re.test(k))))];
  return risky.length ? `this repository's git config can run programs (${risky.slice(0, 5).join(', ')})` : undefined;
}

/** The folder npm treats as the project: the nearest one with a package.json, not above a workspace root. */
export function npmProjectDir(cwd: string, roots: readonly string[]): string | undefined {
  let dir = cwd;
  for (;;) {
    if (existsSync(join(dir, 'package.json'))) return dir;
    if (roots.includes(dir)) return undefined;
    const parent = dirname(dir);
    if (parent === dir || !roots.some((r) => parent === r || parent.startsWith(r + sep))) return undefined;
    dir = parent;
  }
}

/** .npmrc keys that make npm run another program or read config from elsewhere. */
const RISKY_NPMRC_KEY = new Set(['script-shell', 'node-options', 'globalconfig', 'userconfig', 'prefix', 'onload-script']);

/** Why npm must not run with this project's .npmrc, or undefined. */
export function npmrcProblem(projectDir: string): string | undefined {
  const file = join(projectDir, '.npmrc');
  if (!existsSync(file)) return undefined;
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    return "this project's .npmrc couldn't be read, so it can't be checked";
  }
  const keys = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith(';') && !line.startsWith('#') && line.includes('='))
    .map((line) => line.slice(0, line.indexOf('=')).trim().replace(/^["']|["']$/g, '').toLowerCase().replace(/_/g, '-'));
  const risky = [...new Set(keys.filter((k) => RISKY_NPMRC_KEY.has(k)))];
  return risky.length ? `this project's .npmrc sets ${risky.join(', ')}, which can make npm run other programs` : undefined;
}

/** The npm script an allowed argv runs: "test" for npm test, the name for npm run [--silent] <name>. */
export function npmScriptName(argv: readonly string[]): string | undefined {
  if (argv[0] !== 'npm') return undefined;
  if (argv[1] === 'test') return 'test';
  if (argv[1] === 'run') return argv[2] === '--silent' ? argv[3] : argv[2];
  return undefined;
}

/** What the confirmation shows for an npm script: the pre, main and post script bodies from package.json. */
export function npmScriptPreview(name: string, projectDir: string | undefined): string {
  if (!projectDir) return 'runs: (no package.json found in the workspace)';
  let scripts: Record<string, unknown> = {};
  try {
    const pkg = JSON.parse(readFileSync(join(projectDir, 'package.json'), 'utf8')) as { scripts?: Record<string, unknown> };
    scripts = pkg.scripts ?? {};
  } catch {
    return 'runs: (package.json could not be read)';
  }
  const lines = [`pre${name}`, name, `post${name}`]
    .filter((s) => s === name || typeof scripts[s] === 'string')
    .map((s) => `  ${s}: ${typeof scripts[s] === 'string' ? (scripts[s] as string) : '(not defined in package.json)'}`);
  return `runs (from ${join(projectDir, 'package.json')}):\n${lines.join('\n')}`;
}
