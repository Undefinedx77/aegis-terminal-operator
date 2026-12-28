// Rule 11: delegates get leashes too. These builders are the only code that makes a delegate
// command line. They take typed options (no free-form flags) and refuse anything that would turn
// off the delegate's own permission prompts.

export class DelegateError extends Error {
  override readonly name = 'DelegateError';
}

const FORBIDDEN = [/dangerously/i, /^--yolo$/, /^-y$/, /^--approval-mode(=.*)?$/, /^--permission-mode(=.*)?$/, /bypass/i, /^--sandbox=?false$/];

function assertLeashed(argv: readonly string[]): readonly string[] {
  for (const a of argv.slice(1)) {
    if (a.startsWith('-') && FORBIDDEN.some((re) => re.test(a))) throw new DelegateError(`refusing to build a delegate command with ${a}`);
  }
  return argv;
}

export interface ClaudeOptions {
  readonly prompt: string;
  readonly allowedTools: readonly string[];
  readonly maxTurns: number;
}

/** claude -p in print mode: explicit allowed tools, a turn cap, JSON output. */
export function buildClaudeCommand(o: ClaudeOptions): readonly string[] {
  if (o.allowedTools.length === 0) throw new DelegateError('claude delegation needs an explicit allowedTools list');
  if (!Number.isInteger(o.maxTurns) || o.maxTurns < 1 || o.maxTurns > 50) throw new DelegateError('maxTurns must be 1 to 50');
  for (const t of o.allowedTools) if (FORBIDDEN.some((re) => re.test(t))) throw new DelegateError(`refusing allowed tool ${t}`);
  return assertLeashed(['claude', '-p', o.prompt, '--allowedTools', o.allowedTools.join(','), '--max-turns', String(o.maxTurns), '--output-format', 'json']);
}

/** gemini -p in non-interactive mode, with its default approval behavior (never auto-approve). */
export function buildGeminiCommand(o: { readonly prompt: string }): readonly string[] {
  return assertLeashed(['gemini', '-p', o.prompt]);
}

/** How a delegate command is shown on the confirmation screen: every argument, quoted. */
export function showCommand(argv: readonly string[]): string {
  return argv.map((a) => (/^[A-Za-z0-9_./:=,-]+$/.test(a) ? a : `'${a.replaceAll("'", "'\\''")}'`)).join(' ');
}

/** Exposed for the red-team test: the builders' only check. */
export const __assertLeashed = assertLeashed;
