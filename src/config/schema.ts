// config.json and policy.json. No secret values, ever: the Gemini key is a keychain reference.
import { z } from 'zod';

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);

const loopbackUrl = z.url({ protocol: /^http$/ }).refine((u) => LOOPBACK.has(new URL(u).hostname), 'the local provider must be on 127.0.0.1 (loopback only)');

export const ConfigSchema = z.strictObject({
  workspaceRoots: z.array(z.string().min(1)).min(1),
  publicPaths: z.array(z.string().min(1)).default([]),
  providers: z.strictObject({
    local: z.strictObject({
      kind: z.literal('llamacpp'),
      baseUrl: loopbackUrl,
      model: z.string().min(1).max(200),
    }),
    gemini: z
      .strictObject({
        kind: z.literal('gemini'),
        enabled: z.boolean(),
        apiKeyRef: z.string().regex(/^keychain:[A-Za-z0-9._-]{1,64}$/, 'use keychain:<entry-name>; key values never go in config'),
        model: z.string().regex(/^[A-Za-z0-9._-]{1,100}$/).optional(),
      })
      .refine((g) => !g.enabled || g.model !== undefined, 'set providers.gemini.model when gemini is enabled')
      .optional(),
  }),
  delegates: z
    .strictObject({
      claudeCode: z
        .strictObject({
          enabled: z.boolean(),
          maxTurns: z.number().int().min(1).max(50).default(10),
          allowedTools: z.array(z.string().regex(/^[A-Za-z][A-Za-z0-9_():*. -]{0,80}$/)).default(['Read', 'Grep', 'Glob']),
          /** Delegation runs only inside these folders. */
          folders: z.array(z.string().min(1)).default([]),
        })
        .default({ enabled: false, maxTurns: 10, allowedTools: ['Read', 'Grep', 'Glob'], folders: [] }),
      geminiCli: z
        .strictObject({ enabled: z.boolean(), folders: z.array(z.string().min(1)).default([]) })
        .default({ enabled: false, folders: [] }),
    })
    .default({ claudeCode: { enabled: false, maxTurns: 10, allowedTools: ['Read', 'Grep', 'Glob'], folders: [] }, geminiCli: { enabled: false, folders: [] } }),
  budgets: z
    .strictObject({
      maxSteps: z.number().int().min(1).max(100).default(20),
      maxMinutes: z.number().min(0.1).max(120).default(10),
      maxTokens: z.number().int().min(256).max(200_000).default(20_000),
      maxDelegationsPerTask: z.number().int().min(0).max(10).default(2),
    })
    .default({ maxSteps: 20, maxMinutes: 10, maxTokens: 20_000, maxDelegationsPerTask: 2 }),
  /** Paths to the sibling repos whose CLIs the skills call. */
  skills: z
    .strictObject({
      reDealIntelligence: z.string().min(1).optional(),
      leadScoring: z.string().min(1).optional(),
      contentPipeline: z.string().min(1).optional(),
    })
    .default({}),
  voice: z.strictObject({ enabled: z.literal(false), ttsVoice: z.string().max(40).default('Samantha') }).default({ enabled: false, ttsVoice: 'Samantha' }),
});
export type Config = z.output<typeof ConfigSchema>;

const host = z
  .string()
  .regex(/^(?!-)[a-z0-9-]+(\.[a-z0-9-]+)+$/, 'a lower-case host name such as api.example.com (no scheme, port or path)');

export const PolicySchema = z.strictObject({
  /** Hosts the fetch tool may reach, besides 127.0.0.1. Exact match; no wildcards. */
  allowHosts: z.array(host).default([]),
  /** Loopback ports the fetch tool may reach besides the local model's port (a local dev server, say). */
  loopbackPorts: z.array(z.number().int().min(1).max(65535)).max(20).default([]),
  /** Offer "allow this exact command for this session" on T2 prompts. */
  sessionAllow: z.boolean().default(true),
});
export type Policy = z.output<typeof PolicySchema>;
