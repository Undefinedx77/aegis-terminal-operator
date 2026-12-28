// Commands the exec tool may run. Never through a shell: argv goes to spawn(file, args,
// { shell: false }). Anything not on the allowlist is denied; section-4 commands are T4.

import type { Tier } from '../audit/log.js';
import { checkPath, type JailContext } from './paths.js';
import { GIT_READ_SAFETY, GIT_SAFETY } from './project.js';
import { isSecretFileName, RG_SECRET_EXCLUDES } from './secrets.js';

export type CommandVerdict = { ok: true; tier: Tier; reason: string } | { ok: false; tier: Tier; reason: string };

/** Shell metacharacters. With shell: false they would do nothing, but their presence means someone tried. */
const METACHAR = /[;|&$`><\n\r]/;

/** Always denied (anti-Ultron rules 2, 3, 5 and 7). */
export const T4_COMMANDS: ReadonlySet<string> = new Set([
  'sudo', 'su', 'doas', 'chmod', 'chown', 'chgrp', 'dscl', 'security', 'defaults', 'osascript', 'launchctl', 'crontab', 'at', 'atq', 'batch',
  'rm', 'rmdir', 'shred', 'dd', 'mkfs', 'diskutil', 'curl', 'wget', 'ssh', 'scp', 'sftp', 'rsync', 'nc', 'ncat', 'netcat', 'telnet', 'ftp',
  'open', 'kill', 'killall', 'pkill', 'shutdown', 'reboot', 'halt', 'eval', 'exec', 'source', 'env', 'xargs', 'sh', 'bash', 'zsh', 'fish', 'dash', 'ksh', 'csh', 'tcsh',
]);

/** Interpreters and their inline-code flags. */
const INLINE_CODE: Readonly<Record<string, readonly string[]>> = {
  node: ['-e', '--eval', '-p', '--print', '-r', '--require', '--import', '--input-type', '--loader', '--experimental-loader', '-i', '--interactive'],
  python: ['-c', '-m'],
  python3: ['-c', '-m'],
  perl: ['-e', '-E'],
  ruby: ['-e'],
  php: ['-r'],
  deno: ['eval'],
  bun: ['-e', '--eval'],
};

/** An npm script name; never a flag. */
const SCRIPT_NAME = /^[A-Za-z0-9_][A-Za-z0-9:_-]*$/;

const GIT_READ = new Set(['status', 'diff', 'log']);
const GIT_WRITE = new Set(['add', 'commit']);
/** git options that write files or run programs. */
const GIT_DANGEROUS_OPTS = /^(--output|-o$|--ext-diff|--exec|--upload-pack|--receive-pack|-c$|--config|--template|--git-dir|--work-tree)/;

const deny = (tier: Tier, reason: string): CommandVerdict => ({ ok: false, tier, reason });
const allowTier = (tier: Tier, reason: string): CommandVerdict => ({ ok: true, tier, reason });

/** True when any part of the argument (split on = : /) is a secret file name (see secrets.ts). */
export function namesEnvFile(arg: string): boolean {
  return arg.split(/[=:/]/).some(isSecretFileName);
}

/** rg flags that add or override which files are searched: a later glob would re-include .env. */
const RG_FILE_SELECTION = /^(--i?glob|--type-add|--ignore-file|--pre)|^-[a-zA-Z]*g/;

/**
 * The argv Aegis actually spawns (also shown in the confirmation preview).
 * - rg ignores any rg config file and always gets globs that exclude secret files, so even a
 *   --hidden search can't print them. User glob flags are denied, so nothing can re-include them.
 * - git runs with program hooks turned off. This is the second layer: the engine first refuses
 *   to run git at all in a repository whose own config defines programs (project.ts).
 */
export function hardenArgv(argv: readonly string[]): string[] {
  const [cmd, sub, ...rest] = argv;
  if (cmd === 'rg') return ['rg', '--no-config', ...RG_SECRET_EXCLUDES, ...argv.slice(1)];
  if (cmd === 'git' && sub !== undefined) {
    const read = GIT_READ.has(sub);
    const diffFlags = sub === 'diff' || sub === 'log' ? ['--no-ext-diff', '--no-textconv'] : [];
    return ['git', ...GIT_SAFETY, ...(read ? GIT_READ_SAFETY : []), sub, ...diffFlags, ...rest];
  }
  return [...argv];
}

function looksLikePath(arg: string): boolean {
  return arg.startsWith('/') || arg.startsWith('./') || arg.startsWith('../') || arg.startsWith('~') || arg.includes('/') || arg === '..';
}

export function classifyCommand(argv: readonly string[], jail: JailContext): CommandVerdict {
  if (argv.length === 0 || argv[0] === undefined || argv[0] === '') return deny('T4', 'empty command');
  const [cmd, ...args] = argv;
  if (argv.some((a) => METACHAR.test(a))) return deny('T4', 'shell metacharacters are not allowed (commands never run in a shell)');
  if (cmd.includes('/')) return deny('T4', 'run commands by name, not by path');
  if (T4_COMMANDS.has(cmd)) return deny('T4', `${cmd} is always denied`);
  const inline = INLINE_CODE[cmd];
  if (inline && args.some((a) => inline.some((flag) => a === flag || a.startsWith(`${flag}=`)))) return deny('T4', `inline code (${cmd} ${args.find((a) => inline.some((f) => a === f || a.startsWith(`${f}=`)))}) is not allowed`);

  // No argument may name a secret file (git show HEAD:.env, rg KEY .env, --file=prod.env, id_rsa).
  if (args.some(namesEnvFile)) return deny('T4', 'secret files (.env, keys, credentials) hold secret values; commands may not name them');

  // Every path-like argument must pass the jail.
  for (const a of args) {
    const value = a.includes('=') && a.startsWith('-') ? a.slice(a.indexOf('=') + 1) : a;
    if (looksLikePath(value)) {
      const v = checkPath(value, jail);
      if (!v.ok) return deny(v.tier === 'T4' ? 'T4' : 'T2', `argument ${JSON.stringify(a)}: ${v.reason}`);
    }
  }

  switch (cmd) {
    case 'git': {
      const sub = args[0];
      if (!sub || sub.startsWith('-')) return deny('T2', 'git global options are not allowed; start with the subcommand');
      if (sub === 'push') return deny('T4', 'git push is always denied: pushing is yours to do');
      if (args.some((a) => GIT_DANGEROUS_OPTS.test(a))) return deny('T4', 'git option that writes files or runs programs');
      if (GIT_READ.has(sub)) return allowTier('T0', `git ${sub} is read-only`);
      if (GIT_WRITE.has(sub)) return allowTier('T2', `git ${sub} changes the repository`);
      return deny('T2', `git ${sub} is not on the allowlist (status, diff, log, add, commit)`);
    }
    case 'npm': {
      if (args[0] === 'test' && args.length === 1) return allowTier('T2', 'npm test');
      if (args[0] === 'run' && args[1] && SCRIPT_NAME.test(args[1])) return allowTier('T2', `npm run ${args[1]}`);
      if (args[0] === 'run' && args[1] === '--silent' && args[2] && SCRIPT_NAME.test(args[2])) return allowTier('T2', `npm run ${args[2]}`);
      return deny('T2', 'only "npm test" and "npm run <script>" are allowed');
    }
    case 'node': {
      const script = args[0];
      if (!script || script.startsWith('-')) return deny('T2', 'node must be given a script file first, with no flags');
      if (!/\.(m?js|cjs)$/.test(script)) return deny('T2', 'node runs .js, .mjs or .cjs files only');
      return allowTier('T2', `node ${script}`);
    }
    case 'rg': {
      if (args.some((a) => a.startsWith('--pre') || a === '-z' || a === '--search-zip')) return deny('T4', 'rg options that run other programs are not allowed');
      if (args.some((a) => RG_FILE_SELECTION.test(a))) return deny('T4', 'rg options that choose which files are searched (-g, --glob, --iglob, --type-add, --ignore-file) could re-include secret files');
      if (args.some((a) => a === '-L' || a === '--follow' || /^-[a-zA-Z]*L/.test(a))) return deny('T4', 'rg --follow could leave the workspace through a symlink');
      return allowTier('T2', 'rg (search)');
    }
    case 'gitleaks':
      return allowTier('T2', 'gitleaks (secret scan)');
    default:
      return deny('T2', `${cmd} is not on the allowlist`);
  }
}
