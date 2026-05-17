import type { DB } from '../db/db.js';
import { listEnrichCandidates, listBranchesNeedingVerdict } from '../db/repo.js';
import type { VerdictCandidate } from './branch-track.js';

// The OpenClaw worklist (decision Q2, plan §4.2 step 9): emitted on `sync
// --json` and re-queryable idempotently via `ghtt pending --json`. Read-only;
// OpenClaw decides per-item whether to act (enrich heuristic / verdict).

export interface EnrichCandidate {
  pingId: number;
  repo: string;
  readableRef: string;
  type: string;
  reason: string;
  title: string;
  url: string;
}

export interface PendingSummary {
  enrichCandidates: EnrichCandidate[];
  verdictCandidates: VerdictCandidate[];
}

export function buildPending(db: DB): PendingSummary {
  const enrichCandidates = listEnrichCandidates(db).map((p) => ({
    pingId: p.id,
    repo: p.repo,
    readableRef: p.readable_ref,
    type: p.type,
    reason: p.reason,
    title: p.title,
    url: p.url,
  }));

  const verdictCandidates = listBranchesNeedingVerdict(db).map((b) => ({
    branchId: b.id,
    repo: b.repo,
    branch: b.branch,
    headSha: b.head_sha,
  }));

  return { enrichCandidates, verdictCandidates };
}
