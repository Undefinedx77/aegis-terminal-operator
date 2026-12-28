// Where Aegis keeps its state. AEGIS_HOME overrides the default ~/.aegis (tests and the demo use
// temporary folders). Nothing here is ever inside a repository.
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';

export interface AegisPaths {
  readonly home: string;
  readonly userHome: string;
  readonly config: string;
  readonly configFile: string;
  readonly policyFile: string;
  readonly denylistFile: string;
  readonly logs: string;
  readonly backups: string;
  readonly trash: string;
  readonly memory: string;
  readonly run: string;
  readonly bin: string;
  readonly models: string;
}

export function aegisPaths(env: Readonly<Record<string, string | undefined>>): AegisPaths {
  const userHome = env['HOME'] && isAbsolute(env['HOME']) ? env['HOME'] : homedir();
  const home = env['AEGIS_HOME'] ? resolve(env['AEGIS_HOME']) : join(userHome, '.aegis');
  const config = join(home, 'config');
  return {
    home,
    userHome,
    config,
    configFile: join(config, 'config.json'),
    policyFile: join(config, 'policy.json'),
    denylistFile: join(config, 'denylist.txt'),
    logs: join(home, 'logs'),
    backups: join(home, 'backups'),
    trash: join(home, 'trash'),
    memory: join(home, 'memory'),
    run: join(home, 'run'),
    bin: join(home, 'bin'),
    models: join(home, 'models'),
  };
}

/** "~/x" → "<home>/x"; relative paths resolve against `base`. */
export function expandPath(p: string, userHome: string, base: string): string {
  if (p === '~') return userHome;
  if (p.startsWith('~/')) return join(userHome, p.slice(2));
  return resolve(base, p);
}
