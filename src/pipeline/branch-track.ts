import type { DB } from '../db/db.js';
import type { GitHubClient } from '../github/types.js';
import {
  upsertBranch,
  listBranches,
  deleteBranch,
  setBranchPr,
  setBranchCi,
  listBranchesNeedingVerdict,
} from '../db/repo.js';

export function isWithinLookback(pushedAt: string, now: Date, days: number): boolean {
  return new Date(pushedAt).getTime() >= now.getTime() - days * 86_400_000;
}

export interface VerdictCandidate {
  branchId: number;
  repo: string;
  branch: string;
  headSha: string;
}

export interface BranchTrackSummary {
  tracked: number;
  concluded: number;
  concludedFailures: number;
  dropped: number;
  branchesNeedingVerdict: VerdictCandidate[];
}

export interface BranchTrackOptions {
  db: DB;
  client: GitHubClient;
  now: Date;
  lookbackDays: number;
}

export async function trackBranches(opts: BranchTrackOptions): Promise<BranchTrackSummary> {
  const { db, client, now, lookbackDays } = opts;

  // Seed from my public PushEvents (feed is inherently public-only, §6).
  for (const e of await client.listMyPushEvents()) {
    if (!isWithinLookback(e.pushedAt, now, lookbackDays)) continue;
    upsertBranch(db, {
      repo: e.repoFullName,
      branch: e.branch,
      headSha: e.headSha,
      pushedAt: e.pushedAt,
    });
  }

  let dropped = 0;
  let concluded = 0;
  let concludedFailures = 0;

  for (const b of listBranches(db)) {
    const state = await client.getBranchState(b.repo, b.branch);
    const aged = !isWithinLookback(b.pushed_at, now, lookbackDays);

    // Tracking ends: branch gone, PR merged, or pre-PR aged out (§9, no nudge).
    if (!state.exists || state.merged || (!state.hasOpenPr && aged)) {
      deleteBranch(db, b.id);
      dropped++;
      continue;
    }

    setBranchPr(db, b.id, state.hasOpenPr, state.prNumber);

    // CI step-1 (deterministic): conclude only when everything has finished.
    const ci = await client.getCiAggregate(b.repo, b.head_sha);
    if (ci.allConcluded) {
      const conclusion = ci.failed ? 'failure' : 'success';
      setBranchCi(db, b.id, 'concluded', conclusion);
      concluded++;
      if (ci.failed) concludedFailures++;
    }
  }

  const branchesNeedingVerdict: VerdictCandidate[] = listBranchesNeedingVerdict(db).map((b) => ({
    branchId: b.id,
    repo: b.repo,
    branch: b.branch,
    headSha: b.head_sha,
  }));

  return {
    tracked: listBranches(db).length,
    concluded,
    concludedFailures,
    dropped,
    branchesNeedingVerdict,
  };
}
