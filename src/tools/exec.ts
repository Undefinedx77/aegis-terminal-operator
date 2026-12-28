// Run an allowlisted command: spawn(file, args, { shell: false }), a scrubbed environment
// (PATH, HOME, LANG only), a timeout, and output capped at 64 KB. Child pids are recorded so
// `aegis panic` can stop them.

import { spawn } from 'node:child_process';

export const MAX_OUTPUT = 64 * 1024;

export interface ExecResult {
  readonly code: number | null;
  readonly signal: string | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly truncated: boolean;
  readonly timedOut: boolean;
}

export interface ExecOptions {
  readonly cwd: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
  readonly onSpawn?: (pid: number) => void;
  readonly onExit?: (pid: number) => void;
}

export function scrubbedEnv(env: Readonly<Record<string, string | undefined>>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of ['PATH', 'HOME', 'LANG'] as const) {
    const v = env[k];
    if (v !== undefined) out[k] = v;
  }
  return out;
}

/** Signal a child's whole process group (npm, for one, starts children of its own). */
export function killGroup(pid: number, signal: NodeJS.Signals = 'SIGTERM'): void {
  try {
    process.kill(-pid, signal);
  } catch {
    try {
      process.kill(pid, signal);
    } catch {
      // already gone
    }
  }
}

export function runCommand(argv: readonly string[], opts: ExecOptions): Promise<ExecResult> {
  const [file, ...args] = argv;
  if (!file) return Promise.reject(new Error('empty command'));
  if (opts.signal?.aborted) return Promise.reject(new Error('cancelled'));
  return new Promise((resolve, reject) => {
    // detached: the child leads its own process group, so cancel, timeout and `aegis panic` can
    // stop everything it started, not just the first process.
    const child = spawn(file, args, { cwd: opts.cwd, env: scrubbedEnv(opts.env), shell: false, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let cancelled = false;
    const onAbort = () => {
      cancelled = true;
      if (child.pid !== undefined) killGroup(child.pid);
    };
    opts.signal?.addEventListener('abort', onAbort, { once: true });
    let stdout = '';
    let stderr = '';
    let truncated = false;
    let timedOut = false;
    const take = (which: 'out' | 'err') => (chunk: Buffer) => {
      const room = MAX_OUTPUT - stdout.length - stderr.length;
      if (room <= 0) {
        truncated = true;
        return;
      }
      const text = chunk.toString('utf8');
      if (text.length > room) truncated = true;
      if (which === 'out') stdout += text.slice(0, room);
      else stderr += text.slice(0, room);
    };
    child.stdout.on('data', take('out'));
    child.stderr.on('data', take('err'));
    if (child.pid !== undefined) opts.onSpawn?.(child.pid);
    const timer = setTimeout(() => {
      timedOut = true;
      if (child.pid !== undefined) killGroup(child.pid);
    }, opts.timeoutMs ?? 120_000);
    const done = () => {
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onAbort);
      if (child.pid !== undefined) opts.onExit?.(child.pid);
    };
    child.on('error', (error) => {
      done();
      reject(error);
    });
    child.on('close', (code, signal) => {
      done();
      if (cancelled) reject(new Error('cancelled'));
      else resolve({ code, signal, stdout, stderr, truncated, timedOut });
    });
  });
}
