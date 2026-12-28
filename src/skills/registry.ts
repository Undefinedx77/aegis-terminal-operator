// Business skills. Each one calls a sibling repo's CLI as a T2 command (`npm run --silent <cli> -- …`
// in that repo's folder), so it passes the same policy engine, confirmation and audit log as
// anything else. Skills never import the other repos' code.

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { expandPath } from '../config/home.js';
import type { Config } from '../config/schema.js';
import { Budget } from '../core/budget.js';
import type { Session } from '../core/session.js';
import { detect } from '../router/detectors.js';
import { readAudit } from '../audit/log.js';
import { normalizeBriefs, normalizeDeals, normalizeLeads, type BriefResult, type DealResult, type LeadResult } from './normalize.js';

export class SkillError extends Error {
  override readonly name = 'SkillError';
}

export interface SkillContext {
  readonly session: Session;
  readonly config: Config;
  readonly userHome: string;
  readonly cwd: string;
  readonly denylist: readonly string[];
  readonly logsDir: string;
  readonly signal?: AbortSignal;
  readonly now?: () => Date;
}

export interface SkillOutput {
  readonly text: string;
  readonly data?: DealResult[] | LeadResult[] | BriefResult[] | string;
}

type RepoKey = keyof Config['skills'];
const REPO_LABEL: Record<RepoKey, string> = { reDealIntelligence: 're-deal-intelligence', leadScoring: 'b2b-lead-scoring-engine', contentPipeline: 'ai-content-pipeline' };

function repoDir(ctx: SkillContext, key: RepoKey): string {
  const p = ctx.config.skills[key];
  if (!p) throw new SkillError(`set skills.${key} in config.json to your ${REPO_LABEL[key]} folder`);
  const dir = expandPath(p, ctx.userHome, ctx.cwd);
  if (!existsSync(join(dir, 'package.json'))) throw new SkillError(`${REPO_LABEL[key]} not found at ${p}`);
  return dir;
}

const abs = (ctx: SkillContext, p: string) => expandPath(p, ctx.userHome, ctx.cwd);

async function cli(ctx: SkillContext, key: RepoKey, script: string, args: readonly string[], label: string): Promise<string> {
  const res = await ctx.session.runSkillCommand(['npm', 'run', '--silent', script, '--', ...args], repoDir(ctx, key), label, ctx.signal);
  if (res.code !== 0) throw new SkillError(`${label}: ${REPO_LABEL[key]} exited ${res.code}: ${res.stderr.trim().split('\n').slice(-3).join(' ')}`);
  return res.stdout;
}

function parseJsonArray(text: string, label: string): Record<string, unknown>[] {
  try {
    const v: unknown = JSON.parse(text);
    if (Array.isArray(v)) return v as Record<string, unknown>[];
  } catch {
    // fall through
  }
  throw new SkillError(`${label}: the CLI did not return a JSON array`);
}

const table = (rows: readonly (readonly (string | number)[])[]) => {
  const widths = rows[0]?.map((_, c) => Math.max(...rows.map((r) => String(r[c] ?? '').length))) ?? [];
  return rows.map((r) => r.map((v, c) => String(v).padEnd(widths[c] ?? 0)).join('  ').trimEnd()).join('\n');
};

export interface DealsOptions {
  readonly medians?: string;
  readonly buyers?: string;
  readonly top?: number;
}

export async function scoreDeals(ctx: SkillContext, file: string, o: DealsOptions = {}): Promise<SkillOutput> {
  const args = ['score', abs(ctx, file), '--format', 'json', ...(o.medians ? ['--medians', abs(ctx, o.medians)] : [])];
  const rows = parseJsonArray(await cli(ctx, 'reDealIntelligence', 'rdi', args, 'score-deals'), 'score-deals');
  const matches: string[] = [];
  if (o.buyers) {
    for (let i = 1; i <= rows.length; i += 1) {
      matches.push(await cli(ctx, 'reDealIntelligence', 'rdi', ['match', abs(ctx, file), abs(ctx, o.buyers), '--row', String(i), '--top', String(o.top ?? 3)], `match-buyers row ${i}`));
    }
  }
  const deals = normalizeDeals(rows, matches);
  const text = table([['score', 'tier', 'offer', 'call', 'address'], ...deals.map((d) => [d.score, d.tier, d.suggested_offer, d.recommendation, d.address])]);
  return { text, data: deals };
}

export async function offer(ctx: SkillContext, file: string, row: number): Promise<SkillOutput> {
  const text = await cli(ctx, 'reDealIntelligence', 'rdi', ['offer', abs(ctx, file), '--row', String(row)], 'offer');
  return { text: text.trimEnd(), data: text };
}

export async function matchBuyers(ctx: SkillContext, deals: string, buyers: string, row: number): Promise<SkillOutput> {
  const text = await cli(ctx, 'reDealIntelligence', 'rdi', ['match', abs(ctx, deals), abs(ctx, buyers), '--row', String(row)], 'match-buyers');
  return { text: text.trimEnd(), data: text };
}

export async function scoreLeads(ctx: SkillContext, file: string, rubric?: string): Promise<SkillOutput> {
  const args = ['score', abs(ctx, file), '--format', 'json', ...(rubric ? ['--rubric', rubric.endsWith('.json') ? abs(ctx, rubric) : rubric] : [])];
  const leads = normalizeLeads(parseJsonArray(await cli(ctx, 'leadScoring', 'lse', args, 'score-leads'), 'score-leads'));
  return { text: table([['score', 'tier', 'company'], ...leads.map((l) => [l.score, l.tier, l.company])]), data: leads };
}

/**
 * Captions run ai-content-pipeline with its offline mock provider. That repo has no local-model
 * provider yet, and its cloud providers need keys that Aegis's scrubbed child environment never
 * passes on, so no brief leaves the machine through this skill.
 */
export async function captions(ctx: SkillContext, briefs: string, outDir = 'aegis-captions'): Promise<SkillOutput> {
  const out = await cli(ctx, 'contentPipeline', 'acp', ['captions', abs(ctx, briefs), '--provider', 'mock', '--format', 'json', '--out', abs(ctx, outDir)], 'captions');
  const results = normalizeBriefs(parseJsonArray(out, 'captions'));
  return { text: results.map((b) => `${b.id}  ${b.platforms.join(', ')}${b.warnings.length ? `  (${b.warnings.join('; ')})` : ''}`).join('\n'), data: results };
}

/** Daily briefing: open items in TASKS.md files and `git status` of each repo in the workspace roots. */
export async function brief(ctx: SkillContext, repos: readonly string[], tasksFiles: readonly string[], readFile: (p: string) => string): Promise<SkillOutput> {
  const lines: string[] = [];
  for (const f of tasksFiles) {
    const open = readFile(f)
      .split('\n')
      .filter((l) => /^\s*[-*] \[ \]/.test(l))
      .map((l) => `  ${l.trim()}`);
    lines.push(`${f}: ${open.length} open`, ...open.slice(0, 10));
  }
  for (const repo of repos) {
    const res = await ctx.session.runSkillCommand(['git', 'status', '--short'], repo, 'brief', ctx.signal);
    const changed = res.stdout.split('\n').filter(Boolean).length;
    lines.push(`${repo}: ${res.code === 0 ? (changed ? `${changed} changed files` : 'clean') : 'not a git repository'}`);
  }
  return { text: lines.join('\n') || 'Nothing to report.' };
}

/** A session summary for the next session. Refuses to write if the scanner finds anything in it. */
export async function handoff(ctx: SkillContext, target: string): Promise<SkillOutput> {
  const now = (ctx.now ?? (() => new Date()))();
  const events = readAudit(ctx.logsDir, now.toISOString().slice(0, 10));
  const done = events.filter((e) => e.kind === 'result' && e.summary.endsWith(': ok')).map((e) => `- ${e.summary}`);
  const denied = events.filter((e) => e.verdict === 'deny').map((e) => `- ${e.summary}`);
  const text = [
    `# Handoff, ${now.toISOString().slice(0, 10)}`,
    '',
    '## Done this session',
    ...(done.length ? done.slice(-20) : ['- (nothing recorded)']),
    '',
    '## Refused by policy',
    ...(denied.length ? denied.slice(-20) : ['- (none)']),
    '',
    '## Next step',
    '- (fill in)',
    '',
  ].join('\n');
  const findings = detect(text, ctx.denylist);
  if (findings.length) throw new SkillError(`handoff not written: the scanner found ${findings.join(', ')} in it`);
  const result = await ctx.session.runTool('write', { path: target, content: text }, 'write the handoff', new Budget(ctx.config.budgets), [], ctx.signal ?? new AbortController().signal);
  if (!result.startsWith('wrote ')) throw new SkillError(`handoff not written: ${result}`);
  return { text: result, data: text };
}
