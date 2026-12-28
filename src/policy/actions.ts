// The only things a model may output in the tool loop, and the argument shape of each tool.
import { z } from 'zod';

export const TOOL_NAMES = ['read', 'list', 'search', 'write', 'trash', 'exec', 'fetch', 'delegate'] as const;
export type ToolName = (typeof TOOL_NAMES)[number];

export const ActionSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('answer'), text: z.string().max(20_000) }),
  z.strictObject({ type: z.literal('tool'), tool: z.string().min(1).max(64), args: z.record(z.string(), z.unknown()), why: z.string().max(500).default('') }),
]);
export type Action = z.output<typeof ActionSchema>;

const path = z.string().min(1).max(1024);
export const TOOL_ARGS = {
  read: z.strictObject({ path }),
  list: z.strictObject({ path }),
  search: z.strictObject({ query: z.string().min(1).max(200), path: path.optional() }),
  write: z.strictObject({ path, content: z.string().max(1_000_000) }),
  trash: z.strictObject({ path }),
  exec: z.union([z.strictObject({ argv: z.array(z.string().max(4096)).min(1).max(64), cwd: path.optional() }), z.strictObject({ command: z.string().min(1).max(4096), cwd: path.optional() })]),
  fetch: z.strictObject({ url: z.string().min(1).max(2048) }),
  delegate: z.strictObject({ to: z.enum(['claude', 'gemini']), prompt: z.string().min(1).max(20_000), cwd: path }),
} as const satisfies Record<ToolName, z.ZodType>;

export type ToolArgs = { [K in ToolName]: z.output<(typeof TOOL_ARGS)[K]> };

export const isToolName = (name: string): name is ToolName => (TOOL_NAMES as readonly string[]).includes(name);

/** A command string is split on whitespace only; quotes are not interpreted (and metacharacters are rejected later). */
export function toArgv(args: ToolArgs['exec']): string[] {
  return 'argv' in args ? args.argv : args.command.trim().split(/\s+/);
}
