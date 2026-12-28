// Every process Aegis starts is recorded here, so `aegis panic` (or Ctrl-C) can stop all of them.
// Only pids Aegis recorded are ever signalled.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { killGroup } from '../tools/exec.js';

export class ChildRegistry {
  constructor(
    private readonly file: string,
    private readonly kill: (pid: number, signal: NodeJS.Signals) => void = killGroup,
  ) {}

  list(): number[] {
    if (!existsSync(this.file)) return [];
    try {
      const v: unknown = JSON.parse(readFileSync(this.file, 'utf8'));
      return Array.isArray(v) ? v.filter((x): x is number => Number.isInteger(x) && x > 1) : [];
    } catch {
      return [];
    }
  }

  private save(pids: number[]): void {
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
    writeFileSync(this.file, JSON.stringify(pids), { mode: 0o600 });
  }

  add(pid: number): void {
    this.save([...new Set([...this.list(), pid])]);
  }

  remove(pid: number): void {
    this.save(this.list().filter((p) => p !== pid));
  }

  /** Send SIGTERM to every recorded child's process group. Returns how many were signalled. */
  panic(): number {
    let n = 0;
    for (const pid of this.list()) {
      try {
        this.kill(pid, 'SIGTERM');
        n += 1;
      } catch {
        // already gone
      }
    }
    this.save([]);
    return n;
  }
}
