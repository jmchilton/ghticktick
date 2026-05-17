import type { DB } from '../db/db.js';
import type { BranchRow } from '../domain/types.js';
import { buildCiThreadKey } from '../domain/keys.js';
import { upsertPing, type UpsertAction } from '../db/repo.js';

/** A `real` CI verdict spawns a ping (decision Q1/§4.3), idempotent on the
 * synthetic key `ci:<repo>@<head_sha>`. Same lifecycle as §7 thereafter. */
export function spawnCiPing(db: DB, branch: BranchRow, now: Date): UpsertAction {
  const shortSha = branch.head_sha.slice(0, 8);
  const iso = now.toISOString();
  return upsertPing(db, {
    source: 'ci',
    githubThreadKey: buildCiThreadKey(branch.repo, branch.head_sha),
    readableRef: `${branch.repo}@${shortSha}:ci`,
    repo: branch.repo,
    type: 'ci',
    reason: 'ci_failure',
    title: `CI failure: ${branch.branch}`,
    url: `https://github.com/${branch.repo}/commit/${branch.head_sha}/checks`,
    activityAt: iso,
    seenAt: iso,
  }).action;
}
