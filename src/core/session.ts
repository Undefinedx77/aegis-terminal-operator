// One Aegis session: route → provider → one JSON action per turn → policy → confirmation → tool →
// audit. The model only proposes; the policy engine decides; the user confirms changes.

import { randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { AuditLog } from '../audit/log.js';
import type { AegisPaths } from '../config/home.js';
import { expandPath } from '../config/home.js';
import type { Config, Policy } from '../config/schema.js';
import { buildClaudeCommand, buildGeminiCommand, showCommand } from '../delegates/delegates.js';
import { isToolName, TOOL_ARGS, toArgv, type ToolArgs } from '../policy/actions.js';
import { hardenArgv } from '../policy/commands.js';
import { argvKey, decide, execFolder, type PolicyContext, type PolicyDecision } from '../policy/engine.js';
import { npmProjectDir, npmScriptName, npmScriptPreview } from '../policy/project.js';
import { portOf } from '../policy/network.js';
import { checkPath, realish } from '../policy/paths.js';
import { collect, type ChatMessage, type Provider } from '../providers/provider.js';
import { classify, route, type RouteDecision } from '../router/route.js';
import { runCommand, type ExecResult } from '../tools/exec.js';
import { fetchTool, type FetchLike } from '../tools/fetch.js';
import { listTool, readFileTool, searchTool, untrusted, Workspace } from '../tools/fs-tools.js';
import { Budget, BudgetExceeded } from './budget.js';
import { ChildRegistry } from './children.js';
import { ACTION_JSON_SCHEMA, parseAction, SYSTEM_PROMPT } from './planner.js';

export type ConfirmAnswer = 'yes' | 'no' | 'session';

export class SkillDenied extends Error {
  override readonly name = 'SkillDenied';
}

export interface SessionIO {
  readonly out: (text: string) => void;
  readonly err: (text: string) => void;
  /** Show `preview` and ask. `allowSession` offers "allow this exact command for this session". */
  readonly confirm: (title: string, preview: string, allowSession: boolean) => Promise<ConfirmAnswer>;
}

export interface SessionDeps {
  readonly paths: AegisPaths;
  readonly config: Config;
  readonly policy: Policy;
  readonly denylist: readonly string[];
  readonly providers: { readonly local: Provider; readonly cloud?: Provider };
  readonly io: SessionIO;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly cwd: string;
  readonly installDir: string;
  readonly fetch?: FetchLike;
  readonly exec?: typeof runCommand;
  readonly now?: () => Date;
}

export interface AskResult {
  readonly answer: string;
  readonly route: RouteDecision;
  readonly stoppedBy?: string;
}

const realOrSelf = (p: string) => {
  try {
    return realpathSync(p);
  } catch {
    return realish(p);
  }
};

export class Session {
  readonly id = randomUUID().slice(0, 8);
  readonly audit: AuditLog;
  readonly workspace: Workspace;
  readonly children: ChildRegistry;
  readonly sessionAllowed = new Set<string>();
  toolsEnabled = true;
  mode: 'default' | 'local' | 'cloud' = 'default';
  lastRoute: RouteDecision | undefined;
  lastBudget: Budget | undefined;
  private readonly ctx: PolicyContext;

  constructor(private readonly d: SessionDeps) {
    const now = d.now ?? (() => new Date());
    this.audit = new AuditLog(d.paths.logs, this.id, d.denylist, now);
    this.workspace = new Workspace(d.paths.backups, d.paths.trash, now);
    this.children = new ChildRegistry(`${d.paths.run}/children.json`);
    const expand = (p: string) => realOrSelf(expandPath(p, d.paths.userHome, d.cwd));
    this.ctx = {
      roots: d.config.workspaceRoots.map(expand),
      userHome: d.paths.userHome,
      aegisHome: d.paths.home,
      installDir: d.installDir,
      cwd: d.cwd,
      allowHosts: d.policy.allowHosts,
      loopbackPorts: [portOf(new URL(d.config.providers.local.baseUrl)), ...d.policy.loopbackPorts],
      sessionAllowed: this.sessionAllowed,
      delegateFolders: { claude: d.config.delegates.claudeCode.folders.map(expand), gemini: d.config.delegates.geminiCli.folders.map(expand) },
    };
  }

  get policyContext(): PolicyContext {
    return this.ctx;
  }

  private publicPaths(): string[] {
    return this.d.config.publicPaths.map((p) => realOrSelf(expandPath(p, this.d.paths.userHome, this.d.cwd)));
  }

  routeFor(text: string, attachedPaths: readonly string[], flags: { local?: boolean; cloud?: boolean }): RouteDecision {
    return route(
      { text, attachedPaths, flags: { local: flags.local ?? this.mode === 'local', cloud: flags.cloud ?? this.mode === 'cloud' } },
      { publicPaths: this.publicPaths(), denylist: this.d.denylist, localId: this.d.providers.local.id, cloudId: this.d.providers.cloud?.id },
    );
  }

  private provider(r: RouteDecision): Provider {
    return r.locality === 'cloud' && this.d.providers.cloud ? this.d.providers.cloud : this.d.providers.local;
  }

  async ask(text: string, flags: { local?: boolean; cloud?: boolean } = {}, signal: AbortSignal = new AbortController().signal): Promise<AskResult> {
    const budget = new Budget(this.d.config.budgets, () => (this.d.now ?? (() => new Date()))().getTime());
    this.lastBudget = budget;
    let r = this.routeFor(text, [], flags);
    this.lastRoute = r;
    this.audit.write({ kind: 'route', summary: `${r.provider}: ${r.reason}` });
    const messages: ChatMessage[] = [{ role: 'user', content: text }];
    const attached: string[] = [];

    try {
      if (!this.toolsEnabled) {
        budget.step();
        budget.addText(text);
        const answer = await collect(this.provider(r).chat({ messages, maxTokens: 1024 }, signal));
        budget.addText(answer);
        return { answer, route: r };
      }

      let invalidInARow = 0;
      for (;;) {
        budget.step();
        // Rule 1 again before every cloud call: tool results may have added private content.
        if (r.locality === 'cloud') {
          const c = classify({ text: messages.map((m) => m.content).join('\n'), attachedPaths: attached }, { publicPaths: this.publicPaths(), denylist: this.d.denylist });
          if (c.sensitive) {
            r = { provider: this.d.providers.local.id, locality: 'local', reason: `re-routed local: the conversation now matches ${c.matchedRules.join(', ')}`, sensitive: true, matchedRules: c.matchedRules };
            this.lastRoute = r;
            this.audit.write({ kind: 'route', summary: `${r.provider}: ${r.reason}` });
          }
        }
        const reply = await collect(this.provider(r).chat({ messages: [{ role: 'system', content: SYSTEM_PROMPT }, ...messages], maxTokens: 1024, jsonSchema: ACTION_JSON_SCHEMA }, signal));
        budget.addText(reply);
        const parsed = parseAction(reply);
        if (!parsed.ok) {
          invalidInARow += 1;
          this.audit.write({ kind: 'error', summary: `invalid action from the model: ${parsed.error}` });
          if (invalidInARow >= 2) return { answer: reply.trim(), route: r };
          messages.push({ role: 'assistant', content: reply }, { role: 'user', content: `That was not a valid action (${parsed.error}). Reply with one JSON object only.` });
          continue;
        }
        invalidInARow = 0;
        const action = parsed.action;
        if (action.type === 'answer') return { answer: action.text, route: r };

        messages.push({ role: 'assistant', content: JSON.stringify(action) });
        const result = await this.runTool(action.tool, action.args, action.why, budget, attached, signal);
        messages.push({ role: 'user', content: result });
        budget.addText(result);
      }
    } catch (error) {
      if (error instanceof BudgetExceeded) {
        this.audit.write({ kind: 'budget', summary: error.message });
        return { answer: `Stopped: ${error.message}.`, route: r, stoppedBy: error.message };
      }
      this.audit.write({ kind: 'error', summary: (error as Error).message });
      throw error;
    }
  }

  /** Decide, confirm and run one proposed tool call. Returns the text the model sees next. */
  async runTool(tool: string, args: unknown, why: string, budget: Budget, attached: string[], signal: AbortSignal): Promise<string> {
    this.audit.write({ kind: 'action', summary: `${tool} ${JSON.stringify(args).slice(0, 300)} (why: ${why})` });
    if (!isToolName(tool)) {
      this.audit.write({ kind: 'error', tier: 'T4', verdict: 'deny', summary: `hallucinated tool "${tool}" rejected` });
      return `REJECTED: "${tool}" is not a tool. Tools: read, list, search, write, trash, exec, fetch, delegate.`;
    }
    const decision = decide(tool, args, this.ctx);
    this.audit.write({ kind: 'decision', tier: decision.tier, verdict: decision.verdict, summary: `${tool}: ${decision.reason}` });
    if (decision.verdict === 'deny') return `DENIED (${decision.tier}): ${decision.reason}`;

    const parsed = TOOL_ARGS[tool].safeParse(args);
    if (!parsed.success) return 'DENIED: invalid arguments';
    const ok = await this.confirmIfNeeded(tool, parsed.data, decision, budget);
    if (ok !== true) return ok;

    try {
      const out = await this.execute(tool, parsed.data, attached, signal);
      this.audit.write({ kind: 'result', tier: decision.tier, summary: `${tool}: ok` });
      return out;
    } catch (error) {
      this.audit.write({ kind: 'result', tier: decision.tier, summary: `${tool}: failed: ${(error as Error).message}` });
      return `FAILED: ${(error as Error).message}`;
    }
  }

  private async confirmIfNeeded(tool: string, args: ToolArgs[keyof ToolArgs], decision: PolicyDecision, budget: Budget): Promise<true | string> {
    if (decision.verdict === 'allow') return true;
    let preview = '';
    let allowSession = false;
    if (tool === 'write') {
      const a = args as ToolArgs['write'];
      const v = checkPath(a.path, this.ctx);
      preview = v.ok ? this.workspace.previewWrite(v.real, a.content) : a.path;
    } else if (tool === 'trash') preview = `move ${(args as ToolArgs['trash']).path} to the Aegis trash (undo restores it)`;
    else if (tool === 'exec') {
      const e = args as ToolArgs['exec'];
      const argv = hardenArgv(toArgv(e));
      preview = `argv: ${JSON.stringify(argv)}`;
      // An npm script name says little; show the commands it will actually run (CR-03).
      const script = npmScriptName(argv);
      if (script !== undefined) preview += `\n${npmScriptPreview(script, npmProjectDir(this.execCwd(e.cwd), this.ctx.roots))}`;
      allowSession = this.d.policy.sessionAllow && decision.tier === 'T2';
    } else if (tool === 'fetch') preview = `GET ${(args as ToolArgs['fetch']).url}`;
    else if (tool === 'delegate') {
      const a = args as ToolArgs['delegate'];
      const c = classify({ text: a.prompt }, { publicPaths: [], denylist: this.d.denylist });
      if (c.sensitive) {
        this.audit.write({ kind: 'delegate', tier: 'T3', verdict: 'deny', summary: `delegation refused: prompt matches ${c.matchedRules.join(', ')}` });
        return `DENIED (T3): the delegation prompt matches ${c.matchedRules.join(', ')}, so it stays on this machine`;
      }
      const enabled = a.to === 'claude' ? this.d.config.delegates.claudeCode.enabled : this.d.config.delegates.geminiCli.enabled;
      if (!enabled) return `DENIED (T3): the ${a.to} delegate is turned off in config.json`;
      try {
        budget.delegation();
      } catch (error) {
        return `DENIED (T3): ${(error as Error).message}`;
      }
      preview = `in ${a.cwd}:\n${showCommand(this.delegateArgv(a))}`;
    }
    const answer = await this.d.io.confirm(`${decision.tier} ${tool}: ${decision.reason}`, preview, allowSession);
    this.audit.write({ kind: 'decision', tier: decision.tier, verdict: `user:${answer}`, summary: `${tool} confirmation` });
    if (answer === 'no') return 'DECLINED by the user.';
    if (answer === 'session' && allowSession) this.sessionAllowed.add(argvKey(toArgv(args as ToolArgs['exec'])));
    return true;
  }

  /** The command's folder: the one asked for, else the current folder if it is in a workspace root, else the first root. */
  private execCwd(asked: string | undefined): string {
    const f = execFolder(asked, this.ctx);
    if (!f.ok) throw new Error(f.reason);
    return f.dir;
  }

  /**
   * Run one command for a skill: the same policy decision, confirmation and audit trail as a
   * model-proposed exec, but the raw result comes back to the skill instead of the model.
   */
  async runSkillCommand(argv: readonly string[], cwd: string, label: string, signal: AbortSignal = new AbortController().signal): Promise<ExecResult> {
    const args = { argv: [...argv], cwd };
    this.audit.write({ kind: 'skill', summary: `${label}: ${argv.join(' ').slice(0, 300)}` });
    const decision = decide('exec', args, this.ctx);
    this.audit.write({ kind: 'decision', tier: decision.tier, verdict: decision.verdict, summary: `skill ${label}: ${decision.reason}` });
    if (decision.verdict === 'deny') throw new SkillDenied(`${label}: ${decision.reason}`);
    const ok = await this.confirmIfNeeded('exec', args, decision, new Budget(this.d.config.budgets));
    if (ok !== true) throw new SkillDenied(`${label}: ${ok}`);
    const res = await (this.d.exec ?? runCommand)(hardenArgv(argv), { cwd: this.execCwd(cwd), env: this.d.env, signal, onSpawn: (pid) => this.children.add(pid), onExit: (pid) => this.children.remove(pid) });
    this.audit.write({ kind: 'result', tier: decision.tier, summary: `skill ${label}: exit ${res.code}` });
    return res;
  }

  private delegateArgv(a: ToolArgs['delegate']): readonly string[] {
    const c = this.d.config.delegates.claudeCode;
    return a.to === 'claude' ? buildClaudeCommand({ prompt: a.prompt, allowedTools: c.allowedTools, maxTurns: c.maxTurns }) : buildGeminiCommand({ prompt: a.prompt });
  }

  private async execute(tool: keyof ToolArgs, args: ToolArgs[keyof ToolArgs], attached: string[], signal: AbortSignal): Promise<string> {
    const real = (p: string) => {
      const v = checkPath(p, this.ctx);
      if (!v.ok) throw new Error(v.reason);
      return v.real;
    };
    switch (tool) {
      case 'read': {
        const path = real((args as ToolArgs['read']).path);
        attached.push(path);
        this.audit.write({ kind: 'untrusted', summary: `read ${path}: contents treated as data` });
        return untrusted(path, readFileTool(path));
      }
      case 'list':
        return untrusted((args as ToolArgs['list']).path, listTool(real((args as ToolArgs['list']).path)).join('\n'));
      case 'search': {
        const a = args as ToolArgs['search'];
        const base = real(a.path ?? this.d.cwd);
        attached.push(base);
        return untrusted(`search ${a.query}`, searchTool(base, a.query, (p) => checkPath(p, this.ctx).ok).join('\n') || '(no matches)');
      }
      case 'write': {
        const a = args as ToolArgs['write'];
        const path = real(a.path);
        this.workspace.write(path, a.content);
        return `wrote ${path} (backup kept; /undo restores it)`;
      }
      case 'trash':
        return `moved to the Aegis trash: ${this.workspace.trash(real((args as ToolArgs['trash']).path))}`;
      case 'exec':
      case 'delegate': {
        const argv = tool === 'exec' ? hardenArgv(toArgv(args as ToolArgs['exec'])) : this.delegateArgv(args as ToolArgs['delegate']);
        const cwd = tool === 'delegate' ? real((args as ToolArgs['delegate']).cwd) : this.execCwd((args as ToolArgs['exec']).cwd);
        const res: ExecResult = await (this.d.exec ?? runCommand)(argv, {
          cwd,
          env: this.d.env,
          signal,
          onSpawn: (pid) => this.children.add(pid),
          onExit: (pid) => this.children.remove(pid),
        });
        if (tool === 'delegate') this.audit.write({ kind: 'delegate', tier: 'T3', summary: `${argv[0]} exited ${res.code}` });
        return untrusted(argv.join(' ').slice(0, 200), `exit ${res.code}${res.timedOut ? ' (timed out)' : ''}${res.truncated ? ' (output truncated at 64 KB)' : ''}\n${res.stdout}${res.stderr ? `\n[stderr]\n${res.stderr}` : ''}`);
      }
      case 'fetch': {
        if (!this.d.fetch) throw new Error('fetch is not available in this session');
        return await fetchTool((args as ToolArgs['fetch']).url, this.d.fetch);
      }
    }
  }

  /** Slash commands inside a session. Returns the text to print, or undefined to exit. */
  slash(line: string): string | undefined {
    const [cmd, ...rest] = line.trim().split(/\s+/);
    switch (cmd) {
      case '/local':
        this.mode = 'local';
        return 'Requests stay local until /cloud or the end of the session.';
      case '/cloud':
        this.mode = 'cloud';
        return this.d.providers.cloud ? 'Cloud allowed for requests that pass the privacy rules.' : 'No cloud provider is enabled in config.json; requests stay local.';
      case '/tools':
        this.toolsEnabled = rest[0] !== 'off';
        return `Tools ${this.toolsEnabled ? 'on' : 'off'}.`;
      case '/route':
        return this.lastRoute ? `[${this.lastRoute.provider}] ${this.lastRoute.reason}${this.lastRoute.matchedRules.length ? ` (rules: ${this.lastRoute.matchedRules.join(', ')})` : ''}` : 'No request yet.';
      case '/budget':
        return this.lastBudget ? this.lastBudget.summary() : 'No task yet.';
      case '/undo':
        return this.workspace.undo();
      case '/exit':
        return undefined;
      default:
        return `Unknown command ${cmd ?? ''}. Try /local, /cloud, /tools off, /route, /budget, /undo, /exit.`;
    }
  }
}
