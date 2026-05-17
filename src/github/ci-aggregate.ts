// Pure CI step-1 aggregation (requirements §9): a branch head SHA is
// "concluded" once every check-run is completed AND the combined commit-status
// is no longer pending. Any failing check-run or a failed status = failed.

const FAIL_CONCLUSIONS = new Set(['failure', 'timed_out', 'cancelled', 'action_required', 'stale']);

export interface CiAggregate {
  total: number;
  allConcluded: boolean;
  failed: boolean;
}

export function aggregateCi(input: {
  checkRuns: { status: string; conclusion: string | null }[];
  statusState: 'success' | 'failure' | 'pending' | 'none';
  statusCount: number;
}): CiAggregate {
  const total = input.checkRuns.length + input.statusCount;
  if (total === 0) return { total: 0, allConcluded: false, failed: false };

  const checksDone = input.checkRuns.every((c) => c.status === 'completed');
  const statusDone = input.statusState !== 'pending';
  const failed =
    input.checkRuns.some((c) => c.conclusion !== null && FAIL_CONCLUSIONS.has(c.conclusion)) ||
    input.statusState === 'failure';

  return { total, allConcluded: checksDone && statusDone, failed };
}
