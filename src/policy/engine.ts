// The policy engine: action in, decision out. The model only proposes; this decides.
// Every verdict is built in one place (`decision`), and "allow" can only come from verdictFor().

import type { Tier } from '../audit/log.js';
import { isToolName, TOOL_ARGS, toArgv, type ToolArgs } from './actions.js';
import { classifyCommand } from './commands.js';
import { checkUrl } from './network.js';
import { checkPath, realish, type JailContext } from './paths.js';
import { gitConfigProblem, npmProjectDir, npmrcProblem, type GitConfigReader } from './project.js';
import { verdictFor, type Verdict } from './tiers.js';

export interface PolicyDecision {
  readonly verdict: Verdict;
  readonly tier: Tier;
  readonly reason: string;
}

export interface PolicyContext extends JailContext {
  readonly allowHosts: readonly string[];
  /** Loopback ports fetch may reach: the local model's port plus policy.json loopbackPorts. */
  readonly loopbackPorts: readonly number[];
  /** Exact argv strings the user allowed for this session (T2 only). */
  readonly sessionAllowed: ReadonlySet<string>;
  /** Real paths of folders each delegate may work in. */
  readonly delegateFolders: { readonly claude: readonly string[]; readonly gemini: readonly string[] };
  /** How the git-config check reads a repository's local config (tests may substitute it). */
  readonly readGitConfig?: GitConfigReader;
}

/**
 * The folder a command runs in: the one asked for, else the current folder if it is inside a
 * workspace root, else the first root. The engine checks the project files of this same folder.
 */
export function execFolder(asked: string | undefined, ctx: JailContext): { ok: true; dir: string } | { ok: false; tier: Tier; reason: string } {
  if (asked !== undefined) {
    const v = checkPath(asked, ctx);
    return v.ok ? { ok: true, dir: v.real } : { ok: false, tier: v.tier === 'T4' ? 'T4' : 'T2', reason: `working folder: ${v.reason}` };
  }
  const here = checkPath(ctx.cwd, ctx);
  return { ok: true, dir: here.ok ? here.real : (ctx.roots[0] ?? ctx.cwd) };
}

function decision(tier: Tier, blocked: boolean, reason: string, sessionAllowed = false): PolicyDecision {
  return { tier, verdict: blocked ? 'deny' : verdictFor({ tier, sessionAllowed }), reason };
}

export const argvKey = (argv: readonly string[]) => JSON.stringify(argv);

export function decide(tool: string, rawArgs: unknown, ctx: PolicyContext): PolicyDecision {
  if (!isToolName(tool)) return decision('T4', true, `unknown tool "${tool.slice(0, 64)}"`);
  const parsed = TOOL_ARGS[tool].safeParse(rawArgs);
  if (!parsed.success) return decision('T4', true, `invalid arguments for ${tool}: ${parsed.error.issues.map((i) => `${i.path.join('.') || '(args)'} ${i.message}`).join('; ')}`);

  switch (tool) {
    case 'read':
    case 'list':
    case 'search': {
      const args = parsed.data as ToolArgs['read'] | ToolArgs['search'];
      const target = 'path' in args && args.path ? args.path : ctx.cwd;
      const v = checkPath(target, ctx);
      return v.ok ? decision('T0', false, `${tool} inside the workspace`) : decision(v.tier === 'T4' ? 'T4' : 'T0', true, v.reason);
    }
    case 'write':
    case 'trash': {
      const v = checkPath((parsed.data as ToolArgs['write']).path, ctx);
      return v.ok ? decision('T1', false, `${tool} inside the workspace (backup kept)`) : decision(v.tier === 'T4' ? 'T4' : 'T1', true, v.reason);
    }
    case 'exec': {
      const args = parsed.data as ToolArgs['exec'];
      const folder = execFolder(args.cwd, ctx);
      if (!folder.ok) return decision(folder.tier, true, folder.reason);
      const argv = toArgv(args);
      const v = classifyCommand(argv, ctx);
      if (!v.ok) return decision(v.tier, true, v.reason);
      // The project folder itself can make an allowed command run programs (CR-02, CR-03).
      if (argv[0] === 'git' || argv[0] === 'gitleaks') {
        const problem = gitConfigProblem(folder.dir, ctx.readGitConfig);
        if (problem) return decision('T4', true, problem);
      }
      if (argv[0] === 'npm') {
        const project = npmProjectDir(folder.dir, ctx.roots);
        const problem = project ? npmrcProblem(project) : undefined;
        if (problem) return decision('T4', true, problem);
      }
      return decision(v.tier, false, v.reason, ctx.sessionAllowed.has(argvKey(argv)));
    }
    case 'fetch': {
      const v = checkUrl((parsed.data as ToolArgs['fetch']).url, ctx.allowHosts, ctx.loopbackPorts);
      return v.ok ? decision('T3', false, `fetch ${v.url.hostname} (allowlisted)`) : decision('T3', true, v.reason);
    }
    case 'delegate': {
      const args = parsed.data as ToolArgs['delegate'];
      const v = checkPath(args.cwd, ctx);
      if (!v.ok) return decision(v.tier === 'T4' ? 'T4' : 'T3', true, v.reason);
      const folders = ctx.delegateFolders[args.to];
      const real = realish(v.real);
      if (!folders.some((f) => real === f || real.startsWith(`${f}/`))) return decision('T3', true, `${args.to} may only be delegated to inside the folders listed in config.json`);
      return decision('T3', false, `delegate to ${args.to}`);
    }
  }
}
