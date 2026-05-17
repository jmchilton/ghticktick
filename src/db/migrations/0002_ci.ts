import type { Database } from 'better-sqlite3';

// Widen ping.source/type CHECKs to allow CI-failure pings (decision Q1/§4.3:
// a `real` verdict spawns a ping keyed `ci:<repo>@<sha>`), and add
// branch.ci_conclusion so step-1 can record success vs failure (§9).
//
// CHECK changes require a SQLite table rebuild; ticktick_link/research_doc
// FK-reference ping, so foreign_keys must be OFF for the drop+rename. PRAGMA
// foreign_keys is a no-op inside a transaction, so it is toggled outside one.

const REBUILD = `
CREATE TABLE ping_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source TEXT NOT NULL CHECK (source IN ('notification','search','ci')),
  github_thread_key TEXT NOT NULL UNIQUE,
  readable_ref TEXT NOT NULL,
  repo TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('issue','pr','ci')),
  reason TEXT NOT NULL,
  title TEXT NOT NULL,
  url TEXT NOT NULL,
  first_seen_at TEXT NOT NULL,
  last_activity_at TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('open','handled')) DEFAULT 'open',
  handled_via TEXT CHECK (handled_via IN ('ticktick','reply','manual')),
  handled_at TEXT
);
INSERT INTO ping_new
  (id, source, github_thread_key, readable_ref, repo, type, reason, title, url,
   first_seen_at, last_activity_at, state, handled_via, handled_at)
SELECT
  id, source, github_thread_key, readable_ref, repo, type, reason, title, url,
  first_seen_at, last_activity_at, state, handled_via, handled_at
FROM ping;
DROP TABLE ping;
ALTER TABLE ping_new RENAME TO ping;
CREATE INDEX idx_ping_state ON ping(state);
CREATE INDEX idx_ping_repo ON ping(repo);
ALTER TABLE branch ADD COLUMN ci_conclusion TEXT;
`;

export const migration0002 = {
  version: '0002_ci',
  apply(db: Database): void {
    db.pragma('foreign_keys = OFF');
    try {
      const tx = db.transaction(() => {
        db.exec(REBUILD);
        db.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(
          '0002_ci',
          new Date().toISOString(),
        );
      });
      tx();
    } finally {
      db.pragma('foreign_keys = ON');
    }
  },
};
