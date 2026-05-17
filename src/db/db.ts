import Database from 'better-sqlite3';
import { migration0001 } from './migrations/0001_init.js';
import { migration0002 } from './migrations/0002_ci.js';

export type DB = Database.Database;

// Each migration owns its own atomicity (0002 must toggle PRAGMA foreign_keys
// outside a transaction), so it records its own schema_migrations row.
interface Migration {
  version: string;
  apply(db: DB): void;
}

const MIGRATIONS: Migration[] = [migration0001, migration0002];

export function openDb(file: string): DB {
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  return db;
}

/** Apply pending migrations in order. Idempotent: returns versions newly applied. */
export function migrate(db: DB): string[] {
  db.exec(
    'CREATE TABLE IF NOT EXISTS schema_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL);',
  );
  const rows = db.prepare('SELECT version FROM schema_migrations').all() as { version: string }[];
  const applied = new Set(rows.map((r) => r.version));
  const newlyApplied: string[] = [];

  for (const m of MIGRATIONS) {
    if (applied.has(m.version)) continue;
    m.apply(db);
    newlyApplied.push(m.version);
  }
  return newlyApplied;
}
