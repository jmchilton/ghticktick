import { describe, it, expect, beforeEach } from 'vitest';
import { openDb, migrate, type DB } from '../src/db/db.js';
import {
  upsertPing,
  markHandled,
  upsertResearchDoc,
  upsertBranch,
  setBranchCi,
  recordCiVerdict,
  getPingByThreadKey,
} from '../src/db/repo.js';
import { buildPending } from '../src/pipeline/pending.js';
import { resolvePing } from '../src/pipeline/resolve.js';

const NOW = new Date('2026-05-17T12:00:00Z');

function db(): DB {
  const d = openDb(':memory:');
  migrate(d);
  return d;
}

function addPing(d: DB, key: string): number {
  return upsertPing(d, {
    source: 'notification',
    githubThreadKey: key,
    readableRef: `o/r#1:issue`,
    repo: 'o/r',
    type: 'issue',
    reason: 'mention',
    title: `T ${key}`,
    url: 'https://github.com/o/r/issues/1',
    activityAt: '2026-05-17T10:00:00Z',
    seenAt: '2026-05-17T10:00:00Z',
  }).id;
}

let d: DB;
beforeEach(() => {
  d = db();
});

describe('buildPending — OpenClaw worklist (Q2 / §4.2 step 9)', () => {
  it('enrich candidates = open pings without a research doc; verdict candidates = concluded failures w/o verdict', () => {
    const open1 = addPing(d, 'K1');
    const enriched = addPing(d, 'K2');
    upsertResearchDoc(d, enriched, '/x.md', 'https://h/research/K2.html', NOW.toISOString());
    const handled = addPing(d, 'K3');
    markHandled(d, handled, 'reply', NOW.toISOString());

    const bFail = upsertBranch(d, {
      repo: 'o/r',
      branch: 'f',
      headSha: 'sha1',
      pushedAt: '2026-05-17T08:00:00Z',
    });
    setBranchCi(d, bFail, 'concluded', 'failure');
    const bGreen = upsertBranch(d, {
      repo: 'o/r',
      branch: 'g',
      headSha: 'sha2',
      pushedAt: '2026-05-17T08:00:00Z',
    });
    setBranchCi(d, bGreen, 'concluded', 'success');
    const bDecided = upsertBranch(d, {
      repo: 'o/r',
      branch: 'h',
      headSha: 'sha3',
      pushedAt: '2026-05-17T08:00:00Z',
    });
    setBranchCi(d, bDecided, 'concluded', 'failure');
    recordCiVerdict(d, bDecided, 'sha3', 'noise', 'flaky', NOW.toISOString());

    const p = buildPending(d);
    expect(p.enrichCandidates.map((c) => c.pingId)).toEqual([open1]);
    expect(p.verdictCandidates.map((c) => c.branchId)).toEqual([bFail]);
  });

  it('is idempotent: building twice over unchanged state yields equal worklists', () => {
    addPing(d, 'K1');
    expect(buildPending(d)).toEqual(buildPending(d));
  });
});

describe('resolvePing — manual force-close (§5 / §7)', () => {
  it('marks an open ping handled(manual)', () => {
    const id = addPing(d, 'K1');
    const ok = resolvePing(d, id, NOW);
    expect(ok).toBe(true);
    const p = getPingByThreadKey(d, 'K1')!;
    expect(p.state).toBe('handled');
    expect(p.handled_via).toBe('manual');
  });

  it('is idempotent (already handled → no-op, returns false)', () => {
    const id = addPing(d, 'K1');
    resolvePing(d, id, NOW);
    expect(resolvePing(d, id, NOW)).toBe(false);
  });

  it('throws on an unknown ping id', () => {
    expect(() => resolvePing(d, 999, NOW)).toThrow(/ping/i);
  });
});
