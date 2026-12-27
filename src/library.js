// Saved EQs: your own in SQLite, plus the text files in defaults/. Both are plain Equalizer APO text.
import { mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { home } from './amp.js';
import { AmpError, parseApo } from './eq.js';

const DEFAULTS = fileURLToPath(new URL('../defaults/', import.meta.url));

export function readDefaults(dir = DEFAULTS) {
  return readdirSync(dir).filter((f) => f.endsWith('.txt')).map((f) => {
    const text = readFileSync(join(dir, f), 'utf8');
    const tag = (t) => text.match(new RegExp(`^# ${t}: (.+)$`, 'm'))?.[1].trim() ?? null;
    return { name: f.slice(0, -4), headphones: tag('Headphones'), source: tag('Source'), apo: text.replace(/^#.*\r?\n/gm, '').trim(), builtIn: true };
  });
}

export class Library {
  constructor(file = join(home(), 'library.db')) {
    if (file !== ':memory:') mkdirSync(home(), { recursive: true });
    this.db = new Database(file);
    this.db.exec(`CREATE TABLE IF NOT EXISTS eqs (
      name TEXT PRIMARY KEY COLLATE NOCASE, headphones TEXT, source TEXT, apo TEXT NOT NULL,
      updated TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)`);
  }

  /** Your EQs first. One with the same name as a default replaces it in the list. */
  list() {
    const mine = this.db.prepare('SELECT name, headphones, source, apo FROM eqs ORDER BY name').all().map((e) => ({ ...e, builtIn: false }));
    return [...mine, ...readDefaults().filter((d) => !mine.some((m) => m.name.toLowerCase() === d.name.toLowerCase()))];
  }

  get(name) {
    const eq = this.list().find((e) => e.name.toLowerCase() === name.toLowerCase());
    if (!eq) throw new AmpError(`No saved EQ called "${name}"`);
    return eq;
  }

  save({ name, headphones = null, source = null, apo }, { overwrite = false } = {}) {
    if (!name?.trim()) throw new AmpError('The EQ needs a name');
    parseApo(apo);
    if (!overwrite && this.db.prepare('SELECT 1 FROM eqs WHERE name = ?').get(name.trim())) throw new AmpError(`"${name}" is already saved. Pass overwrite to replace it`);
    this.db.prepare(`INSERT INTO eqs (name, headphones, source, apo) VALUES (?, ?, ?, ?)
      ON CONFLICT(name) DO UPDATE SET headphones = excluded.headphones, source = excluded.source, apo = excluded.apo, updated = CURRENT_TIMESTAMP`)
      .run(name.trim(), headphones, source, apo.trim());
    return this.get(name.trim());
  }

  remove(name) {
    if (!this.db.prepare('DELETE FROM eqs WHERE name = ?').run(name).changes) throw new AmpError(`No EQ of yours is called "${name}"`);
  }

  close() { this.db.close(); }
}
