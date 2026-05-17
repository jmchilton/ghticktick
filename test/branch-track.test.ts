import { describe, it, expect, beforeEach } from 'vitest';
import { openDb, migrate, type DB } from '../src/db/db.js';
import { listBranches } from '../src/db/repo.js';
import { trackBranches, isWithinLookback } from '../src/pipeline/branch-track.js';
import { FakeGitHub, type FakeConfig } from './fakes/github.js';
import type { PushEvent, BranchState } from '../src/github/types.js';
import type { CiAggregate } from '../src/github/ci-aggregate.js';

const NOW = new Date('2026-05-17T12:00:00Z');

function db(): DB {
  const d = openDb(':memory:');
  migrate(d);
  return d;
}

function gh(over: Partial<FakeConfig>): FakeGitHub {
  return new FakeGitHub({
    viewer: 'me',
    notifications: { status: 200, etag: 'e', pollIntervalSec: 60, items: [] },
    search: [],
    threads: {},
    ...over,
  });
}

const push = (repo: string, branch: string, sha: string, at: string): PushEvent => ({
  repoFullName: repo,
  branch,
  headSha: sha,
  pushedAt: at,
});

let d: DB;
beforeEach(() => {
  d = db();
});

describe('isWithinLookback', () => {
  it('true within window, false outside', () => {
    expect(isWithinLookback('2026-05-10T00:00:00Z', NOW, 14)).toBe(true);
    expect(isWithinLookback('2026-04-01T00:00:00Z', NOW, 14)).toBe(false);
  });
});

describe('seeding', () => {
  it('tracks pushes within lookback, ignores older ones', async () => {
    const client = gh({
      pushEvents: [
        push('o/r', 'feat', 's1', '2026-05-16T00:00:00Z'),
        push('o/r', 'old', 's2', '2026-04-01T00:00:00Z'),
      ],
    });
    const s = await trackBranches({ db: d, client, now: NOW, lookbackDays: 14 });
    expect(listBranches(d).map((b) => b.branch)).toEqual(['feat']);
    expect(s.tracked).toBe(1);
  });
});

describe('tracking-end conditions', () => {
  const within = '2026-05-16T00:00:00Z';

  it('drops a pre-PR branch once it ages out (no nudge)', async () => {
    // Seed it, then a later run where it is now aged out and still pre-PR.
    await trackBranches({
      db: d,
      client: gh({ pushEvents: [push('o/r', 'b', 's', within)] }),
      now: NOW,
      lookbackDays: 14,
    });
    const later = new Date('2026-06-10T12:00:00Z');
    const s = await trackBranches({ db: d, client: gh({}), now: later, lookbackDays: 14 });
    expect(s.dropped).toBe(1);
    expect(listBranches(d)).toEqual([]);
  });

  it('drops a deleted branch', async () => {
    const states: Record<string, BranchState> = {
      'o/r#b': { exists: false, merged: false, hasOpenPr: false, prNumber: null },
    };
    const s = await trackBranches({
      db: d,
      client: gh({ pushEvents: [push('o/r', 'b', 's', within)], branchStates: states }),
      now: NOW,
      lookbackDays: 14,
    });
    expect(s.dropped).toBe(1);
  });

  it('drops once the PR is merged', async () => {
    const states: Record<string, BranchState> = {
      'o/r#b': { exists: true, merged: true, hasOpenPr: false, prNumber: 7 },
    };
    const s = await trackBranches({
      db: d,
      client: gh({ pushEvents: [push('o/r', 'b', 's', within)], branchStates: states }),
      now: NOW,
      lookbackDays: 14,
    });
    expect(s.dropped).toBe(1);
  });

  it('keeps an open-PR branch even after it ages out', async () => {
    await trackBranches({
      db: d,
      client: gh({ pushEvents: [push('o/r', 'b', 's', within)] }),
      now: NOW,
      lookbackDays: 14,
    });
    const later = new Date('2026-06-10T12:00:00Z');
    const states: Record<string, BranchState> = {
      'o/r#b': { exists: true, merged: false, hasOpenPr: true, prNumber: 9 },
    };
    const s = await trackBranches({
      db: d,
      client: gh({ branchStates: states }),
      now: later,
      lookbackDays: 14,
    });
    expect(s.dropped).toBe(0);
    const b = listBranches(d)[0]!;
    expect(b.has_pr).toBe(1);
    expect(b.pr_number).toBe(9);
  });
});

describe('CI step-1 + verdict candidates', () => {
  const within = '2026-05-16T00:00:00Z';
  const concluded = (failed: boolean): CiAggregate => ({ total: 2, allConcluded: true, failed });

  it('concluded failure → needs verdict; success → not', async () => {
    const client = gh({
      pushEvents: [push('o/r', 'fail', 'sf', within), push('o/r', 'ok', 'so', within)],
      ciAggregates: { 'o/r@sf': concluded(true), 'o/r@so': concluded(false) },
    });
    const s = await trackBranches({ db: d, client, now: NOW, lookbackDays: 14 });
    expect(s.concluded).toBe(2);
    expect(s.concludedFailures).toBe(1);
    expect(s.branchesNeedingVerdict.map((v) => v.branch)).toEqual(['fail']);
  });

  it('pending CI stays pending and needs no verdict', async () => {
    const client = gh({
      pushEvents: [push('o/r', 'wip', 'sw', within)],
      ciAggregates: { 'o/r@sw': { total: 1, allConcluded: false, failed: false } },
    });
    const s = await trackBranches({ db: d, client, now: NOW, lookbackDays: 14 });
    expect(s.concluded).toBe(0);
    expect(s.branchesNeedingVerdict).toEqual([]);
    expect(listBranches(d)[0]!.ci_state).toBe('pending');
  });

  it('a new head SHA resets a previously concluded branch to pending', async () => {
    await trackBranches({
      db: d,
      client: gh({
        pushEvents: [push('o/r', 'b', 'sha1', within)],
        ciAggregates: { 'o/r@sha1': concluded(true) },
      }),
      now: NOW,
      lookbackDays: 14,
    });
    expect(listBranches(d)[0]!.ci_state).toBe('concluded');

    await trackBranches({
      db: d,
      client: gh({ pushEvents: [push('o/r', 'b', 'sha2', '2026-05-17T08:00:00Z')] }),
      now: NOW,
      lookbackDays: 14,
    });
    const b = listBranches(d)[0]!;
    expect(b.head_sha).toBe('sha2');
    expect(b.ci_state).toBe('pending');
    expect(b.ci_conclusion).toBeNull();
  });
});
