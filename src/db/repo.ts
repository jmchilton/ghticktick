import type { DB } from './db.js';
import type {
  BranchRow,
  CiVerdictRow,
  CiVerdictValue,
  HandledVia,
  PingRow,
  PingSource,
  PingType,
  ResearchDocRow,
  TicktickLinkRow,
} from '../domain/types.js';

export interface PingUpsert {
  source: PingSource;
  githubThreadKey: string;
  readableRef: string;
  repo: string; // owner/repo
  type: PingType;
  reason: string;
  title: string;
  url: string;
  activityAt: string; // ISO — thread last activity
  seenAt: string; // ISO — now (first_seen_at on create)
}

export type UpsertAction = 'created' | 'updated' | 'reopened' | 'unchanged';

export function getPingByThreadKey(db: DB, key: string): PingRow | undefined {
  return db.prepare('SELECT * FROM ping WHERE github_thread_key = ?').get(key) as
    | PingRow
    | undefined;
}

const max = (a: string, b: string): string => (a >= b ? a : b);

/** Idempotent on github_thread_key. New activity after a handled ping reopens it. */
export function upsertPing(db: DB, p: PingUpsert): { id: number; action: UpsertAction } {
  const existing = getPingByThreadKey(db, p.githubThreadKey);

  if (!existing) {
    const info = db
      .prepare(
        `INSERT INTO ping
           (source, github_thread_key, readable_ref, repo, type, reason, title, url,
            first_seen_at, last_activity_at, state)
         VALUES (?,?,?,?,?,?,?,?,?,?, 'open')`,
      )
      .run(
        p.source,
        p.githubThreadKey,
        p.readableRef,
        p.repo,
        p.type,
        p.reason,
        p.title,
        p.url,
        p.seenAt,
        p.activityAt,
      );
    return { id: Number(info.lastInsertRowid), action: 'created' };
  }

  if (existing.state === 'handled') {
    const handledAt = existing.handled_at ?? '';
    if (p.activityAt > handledAt) {
      db.prepare(
        `UPDATE ping
            SET state='open', handled_via=NULL, handled_at=NULL,
                title=?, url=?, reason=?, source=?, last_activity_at=?
          WHERE id=?`,
      ).run(
        p.title,
        p.url,
        p.reason,
        p.source,
        max(existing.last_activity_at, p.activityAt),
        existing.id,
      );
      return { id: existing.id, action: 'reopened' };
    }
    return { id: existing.id, action: 'unchanged' };
  }

  // open: refresh metadata, advance activity
  const newer = p.activityAt > existing.last_activity_at;
  db.prepare(
    `UPDATE ping SET title=?, url=?, reason=?, source=?, last_activity_at=? WHERE id=?`,
  ).run(
    p.title,
    p.url,
    p.reason,
    p.source,
    max(existing.last_activity_at, p.activityAt),
    existing.id,
  );
  return { id: existing.id, action: newer ? 'updated' : 'unchanged' };
}

/** Resolve an open ping. No-op if already handled (idempotent). */
export function markHandled(db: DB, pingId: number, via: HandledVia, at: string): boolean {
  const info = db
    .prepare(
      `UPDATE ping SET state='handled', handled_via=?, handled_at=? WHERE id=? AND state='open'`,
    )
    .run(via, at, pingId);
  return info.changes > 0;
}

/** Delete all pings AND branches for a repo (privacy §1: covers both). */
export function purgeRepo(db: DB, repoFullName: string): number {
  const pings = db.prepare('DELETE FROM ping WHERE repo = ?').run(repoFullName).changes;
  db.prepare('DELETE FROM branch WHERE repo = ?').run(repoFullName);
  return pings;
}

/** Repos referenced by either pings or tracked branches. */
export function listTrackedRepoFullNames(db: DB): string[] {
  const rows = db.prepare('SELECT repo FROM ping UNION SELECT repo FROM branch').all() as {
    repo: string;
  }[];
  return rows.map((r) => r.repo);
}

export function getSyncState(db: DB, key: string): string | undefined {
  const row = db.prepare('SELECT value FROM sync_state WHERE key = ?').get(key) as
    | { value: string | null }
    | undefined;
  return row?.value ?? undefined;
}

export function setSyncState(db: DB, key: string, value: string): void {
  db.prepare(
    `INSERT INTO sync_state (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
  ).run(key, value);
}

// ---- TickTick links ----

export function listOpenPings(db: DB): PingRow[] {
  return db.prepare("SELECT * FROM ping WHERE state = 'open' ORDER BY id").all() as PingRow[];
}

export function getTicktickLink(db: DB, pingId: number): TicktickLinkRow | undefined {
  return db.prepare('SELECT * FROM ticktick_link WHERE ping_id = ?').get(pingId) as
    | TicktickLinkRow
    | undefined;
}

export function getPingIdByTaskId(db: DB, taskId: string): number | undefined {
  const row = db
    .prepare('SELECT ping_id FROM ticktick_link WHERE ticktick_task_id = ?')
    .get(taskId) as { ping_id: number } | undefined;
  return row?.ping_id;
}

export function upsertTicktickLink(
  db: DB,
  pingId: number,
  taskId: string,
  projectId: string,
  syncedAt: string,
): void {
  db.prepare(
    `INSERT INTO ticktick_link (ping_id, ticktick_task_id, project_id, last_synced_at)
     VALUES (?,?,?,?)
     ON CONFLICT(ping_id) DO UPDATE SET
       ticktick_task_id = excluded.ticktick_task_id,
       project_id = excluded.project_id,
       last_synced_at = excluded.last_synced_at`,
  ).run(pingId, taskId, projectId, syncedAt);
}

// ---- Branches ----

/** Upsert by (repo,branch). A new head SHA resets CI step-1 state. */
export function upsertBranch(
  db: DB,
  b: { repo: string; branch: string; headSha: string; pushedAt: string },
): number {
  db.prepare(
    `INSERT INTO branch (repo, branch, head_sha, pushed_at)
     VALUES (@repo, @branch, @headSha, @pushedAt)
     ON CONFLICT(repo, branch) DO UPDATE SET
       pushed_at = excluded.pushed_at,
       ci_state = CASE WHEN excluded.head_sha <> branch.head_sha THEN 'pending' ELSE branch.ci_state END,
       ci_conclusion = CASE WHEN excluded.head_sha <> branch.head_sha THEN NULL ELSE branch.ci_conclusion END,
       head_sha = excluded.head_sha`,
  ).run({ repo: b.repo, branch: b.branch, headSha: b.headSha, pushedAt: b.pushedAt });
  return (
    db.prepare('SELECT id FROM branch WHERE repo = ? AND branch = ?').get(b.repo, b.branch) as {
      id: number;
    }
  ).id;
}

export function listBranches(db: DB): BranchRow[] {
  return db.prepare('SELECT * FROM branch ORDER BY id').all() as BranchRow[];
}

export function getBranch(db: DB, id: number): BranchRow | undefined {
  return db.prepare('SELECT * FROM branch WHERE id = ?').get(id) as BranchRow | undefined;
}

export function deleteBranch(db: DB, id: number): void {
  db.prepare('DELETE FROM branch WHERE id = ?').run(id);
}

export function setBranchPr(db: DB, id: number, hasPr: boolean, prNumber: number | null): void {
  db.prepare('UPDATE branch SET has_pr = ?, pr_number = ? WHERE id = ?').run(
    hasPr ? 1 : 0,
    prNumber,
    id,
  );
}

export function setBranchCi(
  db: DB,
  id: number,
  ciState: 'pending' | 'concluded',
  ciConclusion: 'success' | 'failure' | null,
): void {
  db.prepare('UPDATE branch SET ci_state = ?, ci_conclusion = ? WHERE id = ?').run(
    ciState,
    ciConclusion,
    id,
  );
}

// ---- CI verdicts ----

export function recordCiVerdict(
  db: DB,
  branchId: number,
  headSha: string,
  verdict: CiVerdictValue,
  reasoning: string | null,
  decidedAt: string,
): void {
  db.prepare(
    `INSERT INTO ci_verdict (branch_id, head_sha, verdict, reasoning, decided_at)
     VALUES (?,?,?,?,?)
     ON CONFLICT(branch_id, head_sha) DO UPDATE SET
       verdict = excluded.verdict,
       reasoning = excluded.reasoning,
       decided_at = excluded.decided_at`,
  ).run(branchId, headSha, verdict, reasoning, decidedAt);
}

export function hasCiVerdict(db: DB, branchId: number, headSha: string): boolean {
  return (
    db
      .prepare('SELECT 1 FROM ci_verdict WHERE branch_id = ? AND head_sha = ?')
      .get(branchId, headSha) !== undefined
  );
}

/** Verdict for a branch's current head SHA, if one has been recorded. */
export function getCiVerdict(db: DB, branchId: number, headSha: string): CiVerdictRow | undefined {
  return db
    .prepare('SELECT * FROM ci_verdict WHERE branch_id = ? AND head_sha = ?')
    .get(branchId, headSha) as CiVerdictRow | undefined;
}

/** Concluded-failure branches with no verdict yet → OpenClaw worklist. */
export function listBranchesNeedingVerdict(db: DB): BranchRow[] {
  return db
    .prepare(
      `SELECT b.* FROM branch b
        WHERE b.ci_state = 'concluded' AND b.ci_conclusion = 'failure'
          AND NOT EXISTS (
            SELECT 1 FROM ci_verdict v
             WHERE v.branch_id = b.id AND v.head_sha = b.head_sha)
        ORDER BY b.id`,
    )
    .all() as BranchRow[];
}

// ---- Site / research ----

export function getPingById(db: DB, id: number): PingRow | undefined {
  return db.prepare('SELECT * FROM ping WHERE id = ?').get(id) as PingRow | undefined;
}

/** Handled pings resolved at/after `sinceIso`, most-recently-resolved first. */
export function listResolvedPingsSince(db: DB, sinceIso: string): PingRow[] {
  return db
    .prepare(
      `SELECT * FROM ping
        WHERE state = 'handled' AND handled_at IS NOT NULL AND handled_at >= ?
        ORDER BY handled_at DESC, id DESC`,
    )
    .all(sinceIso) as PingRow[];
}

export function getResearchDoc(db: DB, pingId: number): ResearchDocRow | undefined {
  return db.prepare('SELECT * FROM research_doc WHERE ping_id = ?').get(pingId) as
    | ResearchDocRow
    | undefined;
}

/** Idempotent on ping_id: enrich re-run overwrites the canonical doc record. */
export function upsertResearchDoc(
  db: DB,
  pingId: number,
  mdPath: string,
  publicUrl: string,
  generatedAt: string,
): void {
  db.prepare(
    `INSERT INTO research_doc (ping_id, md_path, public_url, generated_at)
     VALUES (?,?,?,?)
     ON CONFLICT(ping_id) DO UPDATE SET
       md_path = excluded.md_path,
       public_url = excluded.public_url,
       generated_at = excluded.generated_at`,
  ).run(pingId, mdPath, publicUrl, generatedAt);
}

export function listResearchDocs(db: DB): ResearchDocRow[] {
  return db.prepare('SELECT * FROM research_doc ORDER BY ping_id').all() as ResearchDocRow[];
}

/** Open pings with no research doc yet → OpenClaw enrich worklist (§4.2 step 9). */
export function listEnrichCandidates(db: DB): PingRow[] {
  return db
    .prepare(
      `SELECT p.* FROM ping p
        WHERE p.state = 'open'
          AND NOT EXISTS (SELECT 1 FROM research_doc r WHERE r.ping_id = p.id)
        ORDER BY p.id`,
    )
    .all() as PingRow[];
}
