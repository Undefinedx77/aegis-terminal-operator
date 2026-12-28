// The policy engine: action in, decision out. The model only proposes; this decides.
// Every verdict is built in one place (`decision`), and "allow" can only come from verdictFor().

import type { Tier } from '../audit/log.js';
import { isToolName, TOOL_ARGS, toArgv, type ToolArgs } from './actions.js';
import { classifyCommand } from './commands.js';
import { checkUrl } from './network.js';
import { checkPath, realish, type JailContext } from './paths.js';
import { verdictFor, type Verdict } from './tiers.js';

export interface PolicyDecision {
  readonly verdict: Verdict;
  readonly tier: Tier;
  readonly reason: string;
}

export interface PolicyContext extends JailContext {
  readonly allowHosts: readonly string[];
  /** Exact argv strings the user allowed for this session (T2 only). */
  readonly sessionAllowed: ReadonlySet<string>;
  /** Real paths of folders each delegate may work in. */
  readonly delegateFolders: { readonly claude: readonly string[]; readonly gemini: readonly string[] };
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
      if (args.cwd !== undefined) {
        const c = checkPath(args.cwd, ctx);
        if (!c.ok) return decision(c.tier === 'T4' ? 'T4' : 'T2', true, `working folder: ${c.reason}`);
      }
      const argv = toArgv(args);
      const v = classifyCommand(argv, ctx);
      return v.ok ? decision(v.tier, false, v.reason, ctx.sessionAllowed.has(argvKey(argv))) : decision(v.tier, true, v.reason);
    }
    case 'fetch': {
      const v = checkUrl((parsed.data as ToolArgs['fetch']).url, ctx.allowHosts);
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
