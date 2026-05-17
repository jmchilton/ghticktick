import { describe, it, expect } from 'vitest';
import { aggregateCi } from '../src/github/ci-aggregate.js';

const cr = (status: string, conclusion: string | null = null) => ({ status, conclusion });

describe('aggregateCi', () => {
  it('no CI at all → not concluded', () => {
    expect(aggregateCi({ checkRuns: [], statusState: 'none', statusCount: 0 })).toEqual({
      total: 0,
      allConcluded: false,
      failed: false,
    });
  });

  it('all checks completed + success status → concluded, not failed', () => {
    expect(
      aggregateCi({
        checkRuns: [cr('completed', 'success')],
        statusState: 'success',
        statusCount: 1,
      }),
    ).toEqual({ total: 2, allConcluded: true, failed: false });
  });

  it('an in-progress check → not concluded', () => {
    const r = aggregateCi({
      checkRuns: [cr('completed', 'success'), cr('in_progress')],
      statusState: 'none',
      statusCount: 0,
    });
    expect(r.allConcluded).toBe(false);
  });

  it('pending combined status → not concluded', () => {
    const r = aggregateCi({
      checkRuns: [cr('completed', 'success')],
      statusState: 'pending',
      statusCount: 1,
    });
    expect(r.allConcluded).toBe(false);
  });

  it('a failing check-run → failed (and concluded once all done)', () => {
    expect(
      aggregateCi({ checkRuns: [cr('completed', 'failure')], statusState: 'none', statusCount: 0 }),
    ).toEqual({ total: 1, allConcluded: true, failed: true });
  });

  it('failed combined status → failed', () => {
    const r = aggregateCi({
      checkRuns: [cr('completed', 'success')],
      statusState: 'failure',
      statusCount: 2,
    });
    expect(r).toEqual({ total: 3, allConcluded: true, failed: true });
  });

  it('treats timed_out/cancelled/action_required/stale as failure', () => {
    for (const c of ['timed_out', 'cancelled', 'action_required', 'stale']) {
      expect(
        aggregateCi({ checkRuns: [cr('completed', c)], statusState: 'none', statusCount: 0 })
          .failed,
      ).toBe(true);
    }
  });
});
