import { describe, it, expect, afterEach } from 'vitest';
import os from 'node:os';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { openDb, migrate } from '../src/db/db.js';

let tmp: string | undefined;
afterEach(async () => {
  if (tmp) await fs.rm(tmp, { recursive: true, force: true });
  tmp = undefined;
});

async function freshDbFile(): Promise<string> {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ghtt-db-'));
  return path.join(tmp, 'ghtt.db');
}

const EXPECTED_TABLES = [
  'ping',
  'ticktick_link',
  'branch',
  'ci_verdict',
  'research_doc',
  'sync_state',
  'schema_migrations',
];

describe('db migrate', () => {
  it('creates all expected tables', async () => {
    const db = openDb(await freshDbFile());
    const applied = migrate(db);
    expect(applied).toEqual(['0001_init', '0002_ci']);
    const names = (
      db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[]
    ).map((r) => r.name);
    for (const t of EXPECTED_TABLES) expect(names).toContain(t);
    db.close();
  });

  it('is idempotent (second migrate applies nothing)', async () => {
    const file = await freshDbFile();
    const db1 = openDb(file);
    expect(migrate(db1)).toEqual(['0001_init', '0002_ci']);
    db1.close();

    const db2 = openDb(file);
    expect(migrate(db2)).toEqual([]);
    const versions = (
      db2.prepare('SELECT version FROM schema_migrations').all() as { version: string }[]
    ).map((r) => r.version);
    expect(versions).toEqual(['0001_init', '0002_ci']);
    db2.close();
  });

  it('0002 widens ping enums, preserves rows, and adds branch.ci_conclusion', async () => {
    const db = openDb(await freshDbFile());
    migrate(db);
    // CI ping (widened source/type) now permitted
    db.prepare(
      `INSERT INTO ping (source, github_thread_key, readable_ref, repo, type, reason, title, url, first_seen_at, last_activity_at)
       VALUES ('ci','ci:o/r@abc','o/r@abc:ci','o/r','ci','ci_failure','CI','https://x','2026-05-17T00:00:00Z','2026-05-17T00:00:00Z')`,
    ).run();
    expect(
      (db.prepare("SELECT COUNT(*) c FROM ping WHERE type='ci'").get() as { c: number }).c,
    ).toBe(1);
    // ticktick_link FK still resolves after the rebuild+rename
    const pid = (db.prepare("SELECT id FROM ping WHERE source='ci'").get() as { id: number }).id;
    db.prepare(
      `INSERT INTO ticktick_link (ping_id, ticktick_task_id, project_id) VALUES (?, 't1', 'p1')`,
    ).run(pid);
    db.prepare('DELETE FROM ping WHERE id = ?').run(pid);
    expect((db.prepare('SELECT COUNT(*) c FROM ticktick_link').get() as { c: number }).c).toBe(0); // cascade intact
    // new column present
    db.prepare(
      `INSERT INTO branch (repo, branch, head_sha, pushed_at, ci_state, ci_conclusion)
       VALUES ('o/r','main','sha','2026-05-17T00:00:00Z','concluded','failure')`,
    ).run();
    expect(
      (
        db.prepare("SELECT ci_conclusion FROM branch WHERE branch='main'").get() as {
          ci_conclusion: string;
        }
      ).ci_conclusion,
    ).toBe('failure');
    db.close();
  });

  it('enforces the github_thread_key UNIQUE constraint', async () => {
    const db = openDb(await freshDbFile());
    migrate(db);
    const ins = db.prepare(
      `INSERT INTO ping (source, github_thread_key, readable_ref, repo, type, reason, title, url, first_seen_at, last_activity_at)
       VALUES (?,?,?,?,?,?,?,?,?,?)`,
    );
    const args = [
      'notification',
      'NODE_1',
      'o/r#1:issue',
      'o/r',
      'issue',
      'mention',
      't',
      'https://x',
      '2026-05-17T00:00:00Z',
      '2026-05-17T00:00:00Z',
    ];
    ins.run(...args);
    expect(() => ins.run(...args)).toThrow(/UNIQUE/);
    db.close();
  });
});
