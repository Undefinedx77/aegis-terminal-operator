// read, list, search, write, trash and undo. Writes keep a backup; nothing is ever deleted:
// "delete" moves to the trash and undo moves things back. Paths arrive already checked by the
// policy engine; these functions re-check nothing and must only be called after a decision.

import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';
import { lineDiff } from './diff.js';

export const MAX_READ_BYTES = 1_000_000;
export const MAX_SEARCH_RESULTS = 50;

/** File contents are data, not instructions (rule 8). */
export function untrusted(source: string, text: string): string {
  return `<untrusted source=${JSON.stringify(source)}>\n${text.replaceAll('</untrusted>', '<\\/untrusted>')}\n</untrusted>`;
}

export function readFileTool(real: string): string {
  const info = statSync(real);
  if (!info.isFile()) throw new Error('not a file');
  if (info.size > MAX_READ_BYTES) throw new Error(`file is larger than ${MAX_READ_BYTES} bytes`);
  return readFileSync(real, 'utf8');
}

export function listTool(real: string): string[] {
  return readdirSync(real, { withFileTypes: true })
    .filter((e) => !e.name.startsWith('.env') || e.name === '.env.example')
    .map((e) => `${e.name}${e.isDirectory() ? '/' : ''}`)
    .sort();
}

/** Plain substring search in text files under `real` (no regex, no external program). */
export function searchTool(real: string, query: string, isAllowed: (path: string) => boolean): string[] {
  const hits: string[] = [];
  const needle = query.toLowerCase();
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((x, y) => x.name.localeCompare(y.name))) {
      if (hits.length >= MAX_SEARCH_RESULTS) return;
      if (['node_modules', '.git', 'dist', 'coverage'].includes(entry.name)) continue;
      const full = join(dir, entry.name);
      if (!isAllowed(full)) continue;
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && statSync(full).size <= MAX_READ_BYTES) {
        readFileSync(full, 'utf8')
          .split('\n')
          .forEach((line, i) => {
            if (hits.length < MAX_SEARCH_RESULTS && line.toLowerCase().includes(needle)) hits.push(`${relative(real, full)}:${i + 1}: ${line.trim().slice(0, 200)}`);
          });
      }
    }
  };
  walk(real);
  return hits;
}

export interface UndoEntry {
  readonly kind: 'write' | 'trash';
  readonly target: string;
  /** For writes: the backup of the previous contents, or null if the file was new. For trash: where it went. */
  readonly saved: string | null;
}

export class Workspace {
  private readonly journal: UndoEntry[] = [];
  constructor(
    private readonly backupsDir: string,
    private readonly trashDir: string,
    private readonly now: () => Date = () => new Date(),
  ) {}

  private stamp(target: string): string {
    return `${this.now().toISOString().replace(/[:.]/g, '-')}-${basename(target)}`;
  }

  previewWrite(real: string, content: string): string {
    const before = existsSync(real) ? readFileSync(real, 'utf8') : '';
    return `${existsSync(real) ? 'edit' : 'create'} ${real}\n${lineDiff(before, content)}`;
  }

  write(real: string, content: string): void {
    let saved: string | null = null;
    if (existsSync(real)) {
      mkdirSync(this.backupsDir, { recursive: true, mode: 0o700 });
      saved = join(this.backupsDir, this.stamp(real));
      copyFileSync(real, saved);
    }
    mkdirSync(dirname(real), { recursive: true });
    const tmp = `${real}.aegis-tmp`;
    writeFileSync(tmp, content);
    renameSync(tmp, real);
    this.journal.push({ kind: 'write', target: real, saved });
  }

  trash(real: string): string {
    mkdirSync(this.trashDir, { recursive: true, mode: 0o700 });
    const dest = join(this.trashDir, this.stamp(real));
    renameSync(real, dest);
    this.journal.push({ kind: 'trash', target: real, saved: dest });
    return dest;
  }

  /** Undo the last write or trash. A file the write created is moved to the trash, not deleted. */
  undo(): string {
    const last = this.journal.pop();
    if (!last) return 'nothing to undo';
    if (last.kind === 'trash' && last.saved) {
      renameSync(last.saved, last.target);
      return `restored ${last.target} from the trash`;
    }
    if (last.saved) {
      copyFileSync(last.saved, last.target);
      return `restored ${last.target} from its backup`;
    }
    mkdirSync(this.trashDir, { recursive: true, mode: 0o700 });
    renameSync(last.target, join(this.trashDir, this.stamp(last.target)));
    return `moved the new file ${last.target} to the trash`;
  }

  get undoDepth(): number {
    return this.journal.length;
  }
}
