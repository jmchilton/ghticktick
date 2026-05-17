import type { Database } from 'better-sqlite3';

// Initial schema. Tables per requirements §14 (indicative); github_thread_key
// is the dedup spine, with readable_ref as the human-facing alias (decision Q3).
// (source/type CHECKs widened for CI pings in 0002.)

const SQL = `
CREATE TABLE ping (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source TEXT NOT NULL CHECK (source IN ('notification','search')),
  github_thread_key TEXT NOT NULL UNIQUE,
  readable_ref TEXT NOT NULL,
  repo TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('issue','pr')),
  reason TEXT NOT NULL,
  title TEXT NOT NULL,
  url TEXT NOT NULL,
  first_seen_at TEXT NOT NULL,
  last_activity_at TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('open','handled')) DEFAULT 'open',
  handled_via TEXT CHECK (handled_via IN ('ticktick','reply','manual')),
  handled_at TEXT
);

CREATE TABLE ticktick_link (
  ping_id INTEGER PRIMARY KEY REFERENCES ping(id) ON DELETE CASCADE,
  ticktick_task_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  last_synced_at TEXT
);

CREATE TABLE branch (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  repo TEXT NOT NULL,
  branch TEXT NOT NULL,
  head_sha TEXT NOT NULL,
  has_pr INTEGER NOT NULL DEFAULT 0,
  pr_number INTEGER,
  ci_state TEXT NOT NULL CHECK (ci_state IN ('pending','concluded')) DEFAULT 'pending',
  pushed_at TEXT NOT NULL,
  UNIQUE (repo, branch)
);

CREATE TABLE ci_verdict (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  branch_id INTEGER NOT NULL REFERENCES branch(id) ON DELETE CASCADE,
  head_sha TEXT NOT NULL,
  verdict TEXT NOT NULL CHECK (verdict IN ('real','noise','na')),
  reasoning TEXT,
  decided_at TEXT NOT NULL,
  UNIQUE (branch_id, head_sha)
);

CREATE TABLE research_doc (
  ping_id INTEGER PRIMARY KEY REFERENCES ping(id) ON DELETE CASCADE,
  md_path TEXT NOT NULL,
  public_url TEXT NOT NULL,
  generated_at TEXT NOT NULL
);

CREATE TABLE sync_state (
  key TEXT PRIMARY KEY,
  value TEXT
);

CREATE INDEX idx_ping_state ON ping(state);
CREATE INDEX idx_ping_repo ON ping(repo);
CREATE INDEX idx_branch_ci_state ON branch(ci_state);
`;

export const migration0001 = {
  version: '0001_init',
  apply(db: Database): void {
    const tx = db.transaction(() => {
      db.exec(SQL);
      db.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(
        '0001_init',
        new Date().toISOString(),
      );
    });
    tx();
  },
};
