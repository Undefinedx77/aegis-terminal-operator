// Rule 10: memory is plain files you can read, written only when you say "remember".
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export interface Memory {
  readonly id: string;
  readonly text: string;
}

export class MemoryStore {
  constructor(
    private readonly dir: string,
    private readonly trashDir: string,
    private readonly now: () => Date = () => new Date(),
  ) {}

  remember(text: string): Memory {
    const clean = text.trim();
    if (!clean) throw new Error('nothing to remember');
    if (clean.length > 2000) throw new Error('keep a memory under 2000 characters');
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const base = this.now().toISOString().slice(0, 19).replace(/[:T]/g, '-');
    let id = base;
    for (let n = 2; existsSync(join(this.dir, `${id}.md`)); n += 1) id = `${base}-${n}`;
    writeFileSync(join(this.dir, `${id}.md`), `${clean}\n`, { mode: 0o600 });
    return { id, text: clean };
  }

  list(): Memory[] {
    if (!existsSync(this.dir)) return [];
    return readdirSync(this.dir)
      .filter((f) => f.endsWith('.md'))
      .map((f) => f.slice(0, -3))
      .sort()
      .map((id) => ({ id, text: readFileSync(join(this.dir, `${id}.md`), 'utf8').trim() }));
  }

  /** Moves the memory to the trash (rule 7: nothing is deleted). */
  forget(id: string): boolean {
    if (!/^[0-9-]+$/.test(id)) return false;
    const file = join(this.dir, `${id}.md`);
    if (!existsSync(file)) return false;
    mkdirSync(this.trashDir, { recursive: true, mode: 0o700 });
    renameSync(file, join(this.trashDir, `memory-${id}.md`));
    return true;
  }
}
