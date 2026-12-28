// Start llama.cpp's llama-server only while Aegis is in use (no background daemon), bound to
// 127.0.0.1, and stop it on exit. Aegis's own code with a fixed argv: the agent cannot reach it.
// Tested with a fake spawn; not live-tested against a real llama-server (see docs/MODELS.md).

import { spawn as nodeSpawn } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { AegisPaths } from '../config/home.js';
import type { ChildRegistry } from '../core/children.js';

export interface ServerDeps {
  readonly probe: (url: string) => Promise<boolean>;
  readonly spawn: (file: string, args: readonly string[]) => { pid?: number | undefined; kill: (signal: NodeJS.Signals) => boolean };
  readonly sleep: (ms: number) => Promise<void>;
  readonly children?: ChildRegistry;
}

export type ServerState =
  | { readonly status: 'running'; readonly started: false; stop(): void }
  | { readonly status: 'started'; readonly started: true; readonly model: string; stop(): void }
  | { readonly status: 'unavailable'; readonly started: false; readonly reason: string; stop(): void };

const noop = () => undefined;

/** The model file: one whose name starts with the configured model id, else the only .gguf there is. */
export function pickModel(modelsDir: string, model: string): string | undefined {
  if (!existsSync(modelsDir)) return undefined;
  const files = readdirSync(modelsDir).filter((f) => f.endsWith('.gguf')).sort();
  const named = files.find((f) => f.toLowerCase().startsWith(model.toLowerCase()));
  if (named) return join(modelsDir, named);
  return files.length === 1 && files[0] ? join(modelsDir, files[0]) : undefined;
}

export function serverArgs(modelPath: string, baseUrl: string): string[] {
  const port = new URL(baseUrl).port || '8080';
  return ['-m', modelPath, '--host', '127.0.0.1', '--port', port, '--ctx-size', '4096'];
}

export async function ensureLocalServer(paths: AegisPaths, baseUrl: string, model: string, deps: ServerDeps, waitMs = 60_000): Promise<ServerState> {
  const health = `${baseUrl.replace(/\/$/, '')}/models`;
  if (await deps.probe(health)) return { status: 'running', started: false, stop: noop };
  const bin = join(paths.bin, 'llama-server');
  if (!existsSync(bin)) return { status: 'unavailable', started: false, reason: `llama-server not found in ${paths.bin}`, stop: noop };
  const modelPath = pickModel(paths.models, model);
  if (!modelPath) return { status: 'unavailable', started: false, reason: `no model matching "${model}" in ${paths.models}`, stop: noop };

  const child = deps.spawn(bin, serverArgs(modelPath, baseUrl));
  if (child.pid !== undefined) deps.children?.add(child.pid);
  const stop = () => {
    child.kill('SIGTERM');
    if (child.pid !== undefined) deps.children?.remove(child.pid);
  };
  for (let waited = 0; waited < waitMs; waited += 500) {
    if (await deps.probe(health)) return { status: 'started', started: true, model: modelPath, stop };
    await deps.sleep(500);
  }
  stop();
  return { status: 'unavailable', started: false, reason: `llama-server did not answer within ${Math.round(waitMs / 1000)} s`, stop: noop };
}

/* c8 ignore start */
export const realServerDeps = (children: ChildRegistry): ServerDeps => ({
  probe: async (url) => {
    try {
      return (await fetch(url, { signal: AbortSignal.timeout(1000) })).ok;
    } catch {
      return false;
    }
  },
  spawn: (file, args) => nodeSpawn(file, [...args], { stdio: 'ignore', env: { PATH: '/usr/bin:/bin', HOME: process.env['HOME'] ?? '' } }),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  children,
});
/* c8 ignore stop */
