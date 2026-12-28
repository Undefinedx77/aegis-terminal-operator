// aegis doctor: hardware, runtime, model, config and policy checks. The commands here are fixed
// (no user or model input reaches them) and are run by Aegis itself, not through the agent tools.

import { execFile } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { AegisPaths } from '../config/home.js';
import { loadConfig } from '../config/load.js';

export type Runner = (file: string, args: readonly string[]) => Promise<string>;

export const defaultRunner: Runner = (file, args) =>
  new Promise((resolve) => {
    execFile(file, [...args], { timeout: 5000, env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin' } }, (error, stdout) => resolve(error ? '' : stdout.trim()));
  });

export interface DoctorLine {
  readonly ok: boolean | 'warn';
  readonly label: string;
  readonly detail: string;
}

/** Model size advice from RAM, per the blueprint's rule of thumb. */
export function modelAdvice(ramGb: number): string {
  if (ramGb <= 0) return 'unknown RAM: start with a 1.5B model';
  if (ramGb < 12) return `${ramGb} GB RAM: stay at 3B parameters or smaller (Q4 GGUF, about 1–2.5 GB)`;
  if (ramGb < 24) return `${ramGb} GB RAM: 3–4B is comfortable; 7B works but is slow on CPU`;
  return `${ramGb} GB RAM: up to 7B is practical on CPU`;
}

export async function doctor(paths: AegisPaths, run: Runner = defaultRunner, probe: (url: string) => Promise<boolean> = defaultProbe): Promise<DoctorLine[]> {
  const lines: DoctorLine[] = [];
  const os = await run('/usr/bin/sw_vers', ['-productVersion']);
  lines.push({ ok: os ? true : 'warn', label: 'macOS', detail: os || 'not macOS, or sw_vers unavailable' });
  const cpu = await run('/usr/sbin/sysctl', ['-n', 'machdep.cpu.brand_string']);
  lines.push({ ok: cpu ? true : 'warn', label: 'CPU', detail: cpu || 'unknown' });
  const mem = Number(await run('/usr/sbin/sysctl', ['-n', 'hw.memsize']));
  const ramGb = Number.isFinite(mem) && mem > 0 ? Math.round(mem / 1_073_741_824) : 0;
  lines.push({ ok: ramGb >= 8 ? true : 'warn', label: 'RAM', detail: modelAdvice(ramGb) });
  const leaf7 = await run('/usr/sbin/sysctl', ['-n', 'machdep.cpu.leaf7_features']);
  const avx2 = /\bAVX2\b/.test(leaf7);
  lines.push({ ok: avx2 ? true : 'warn', label: 'AVX2', detail: avx2 ? 'present (faster local models)' : 'not reported (Apple silicon, or an older CPU)' });
  const df = await run('/bin/df', ['-k', paths.userHome]);
  const freeKb = Number(df.split('\n')[1]?.trim().split(/\s+/)[3]);
  const freeGb = Number.isFinite(freeKb) ? Math.floor(freeKb / 1_048_576) : -1;
  lines.push({ ok: freeGb >= 10 ? true : 'warn', label: 'Disk', detail: freeGb >= 0 ? `${freeGb} GB free in your home folder (want 10 GB or more)` : 'unknown' });

  const server = join(paths.bin, 'llama-server');
  lines.push({ ok: existsSync(server) ? true : 'warn', label: 'Runtime', detail: existsSync(server) ? server : `llama-server not found in ${paths.bin} (see docs/SETUP-MACOS-12.md)` });
  const models = existsSync(paths.models) ? readdirSync(paths.models).filter((f) => f.endsWith('.gguf')) : [];
  lines.push({ ok: models.length ? true : 'warn', label: 'Model', detail: models.length ? models.map((m) => `${m} (${(statSync(join(paths.models, m)).size / 1e9).toFixed(1)} GB)`).join(', ') : `no .gguf model in ${paths.models} (see docs/MODELS.md)` });

  try {
    const { config, policy } = loadConfig(paths);
    lines.push({ ok: true, label: 'Config', detail: `${paths.configFile}: valid` });
    lines.push({ ok: true, label: 'Policy', detail: `${policy.allowHosts.length} allowlisted host(s); everything else denied` });
    const up = await probe(`${config.providers.local.baseUrl.replace(/\/$/, '')}/models`);
    lines.push({ ok: up ? true : 'warn', label: 'Local server', detail: up ? `${config.providers.local.baseUrl} answering` : `${config.providers.local.baseUrl} not answering (aegis starts it when needed)` });
  } catch (error) {
    lines.push({ ok: false, label: 'Config', detail: (error as Error).message });
  }
  return lines;
}

async function defaultProbe(url: string): Promise<boolean> {
  const u = new URL(url);
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname)) return false;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(1000) });
    return res.ok;
  } catch {
    return false;
  }
}

export function formatDoctor(lines: readonly DoctorLine[]): string {
  return lines.map((l) => `${l.ok === true ? 'ok  ' : l.ok === 'warn' ? 'warn' : 'FAIL'}  ${l.label.padEnd(12)} ${l.detail}`).join('\n');
}
