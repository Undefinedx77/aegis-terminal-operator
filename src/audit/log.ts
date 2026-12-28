// Append-only audit log: one JSON object per line, one file per day, folder 0700, files 0600.
// Summaries are redacted before they are written; raw file contents and secrets never are.

import { appendFileSync, chmodSync, existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { redact } from '../router/detectors.js';

export type Tier = 'T0' | 'T1' | 'T2' | 'T3' | 'T4';

export interface AuditEvent {
  readonly ts: string;
  readonly session: string;
  readonly kind: 'route' | 'action' | 'decision' | 'result' | 'delegate' | 'error' | 'untrusted' | 'budget' | 'skill';
  readonly tier?: Tier;
  readonly verdict?: string;
  readonly summary: string;
}

export const MAX_SUMMARY = 500;

export class AuditLog {
  constructor(
    private readonly dir: string,
    readonly session: string,
    private readonly denylist: readonly string[] = [],
    private readonly now: () => Date = () => new Date(),
  ) {}

  file(date = this.now()): string {
    return join(this.dir, `audit-${date.toISOString().slice(0, 10)}.jsonl`);
  }

  write(event: Omit<AuditEvent, 'ts' | 'session'>): AuditEvent {
    const summary = redact(event.summary, this.denylist).replace(/\s+/g, ' ').slice(0, MAX_SUMMARY);
    const full: AuditEvent = { ts: this.now().toISOString(), session: this.session, ...event, summary };
    if (!existsSync(this.dir)) mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const path = this.file();
    const isNew = !existsSync(path);
    appendFileSync(path, `${JSON.stringify(full)}\n`, { mode: 0o600 });
    if (isNew) chmodSync(path, 0o600);
    return full;
  }
}

/** Events from the log files, oldest first. `day` is YYYY-MM-DD to read one day. */
export function readAudit(dir: string, day?: string): AuditEvent[] {
  if (!existsSync(dir)) return [];
  const files = readdirSync(dir)
    .filter((f) => /^audit-\d{4}-\d{2}-\d{2}\.jsonl$/.test(f) && (!day || f === `audit-${day}.jsonl`))
    .sort();
  return files.flatMap((f) =>
    readFileSync(join(dir, f), 'utf8')
      .split('\n')
      .filter(Boolean)
      .flatMap((line) => {
        try {
          return [JSON.parse(line) as AuditEvent];
        } catch {
          return [];
        }
      }),
  );
}
