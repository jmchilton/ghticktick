import { describe, it, expect, afterEach } from 'vitest';
import { withTempConfigDir } from './helpers.js';
import { dbPath } from '../src/config/paths.js';
import { openDb, migrate } from '../src/db/db.js';
import {
  upsertBranch,
  getPingByThreadKey,
  listBranchesNeedingVerdict,
  setBranchCi,
} from '../src/db/repo.js';
import { parseCiVerdictArgs, runCiVerdict } from '../src/commands/ci-verdict.js';

const argv = (...rest: string[]) => ['node', 'ghtt', 'ci-verdict', ...rest];

describe('parseCiVerdictArgs', () => {
  it('parses a valid invocation', () => {
    expect(parseCiVerdictArgs(argv('5', '--real', '--reason', 'genuine break'))).toEqual({
      branchId: 5,
      verdict: 'real',
      reason: 'genuine break',
    });
  });
  it('supports --reason=form and --noise', () => {
    expect(parseCiVerdictArgs(argv('3', '--noise', '--reason=flaky infra'))).toEqual({
      branchId: 3,
      verdict: 'noise',
      reason: 'flaky infra',
    });
  });
  it('rejects missing/!int branch id, missing/both flags, missing reason', () => {
    expect(parseCiVerdictArgs(argv('x', '--real', '--reason', 'r'))).toHaveProperty('error');
    expect(parseCiVerdictArgs(argv('1', '--reason', 'r'))).toHaveProperty('error');
    expect(parseCiVerdictArgs(argv('1', '--real', '--noise', '--reason', 'r'))).toHaveProperty(
      'error',
    );
    expect(parseCiVerdictArgs(argv('1', '--real'))).toHaveProperty('error');
  });
});

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => {
  await cleanup?.();
  cleanup = undefined;
});

async function seedConcludedFailureBranch(): Promise<number> {
  const db = openDb(dbPath());
  migrate(db);
  const id = upsertBranch(db, {
    repo: 'o/r',
    branch: 'feat',
    headSha: 'deadbeefcafe',
    pushedAt: '2026-05-16T00:00:00Z',
  });
  setBranchCi(db, id, 'concluded', 'failure');
  db.close();
  return id;
}

describe('runCiVerdict', () => {
  it('real → records verdict + spawns an idempotent ci ping', async () => {
    const t = await withTempConfigDir();
    cleanup = t.cleanup;
    const branchId = await seedConcludedFailureBranch();

    expect(await runCiVerdict(argv(String(branchId), '--real', '--reason', 'real break'))).toBe(0);

    const db = openDb(dbPath());
    migrate(db);
    const key = 'ci:o/r@deadbeefcafe';
    const ping = getPingByThreadKey(db, key)!;
    expect(ping.source).toBe('ci');
    expect(ping.type).toBe('ci');
    expect(ping.state).toBe('open');
    expect(listBranchesNeedingVerdict(db)).toEqual([]); // verdict now exists
    db.close();

    // Idempotent: second identical call → no duplicate ping.
    expect(await runCiVerdict(argv(String(branchId), '--real', '--reason', 'real break'))).toBe(0);
    const db2 = openDb(dbPath());
    migrate(db2);
    expect(
      (db2.prepare("SELECT COUNT(*) c FROM ping WHERE source='ci'").get() as { c: number }).c,
    ).toBe(1);
    db2.close();
  });

  it('noise → records verdict, spawns no ping', async () => {
    const t = await withTempConfigDir();
    cleanup = t.cleanup;
    const branchId = await seedConcludedFailureBranch();

    expect(await runCiVerdict(argv(String(branchId), '--noise', '--reason', 'flaky'))).toBe(0);

    const db = openDb(dbPath());
    migrate(db);
    expect((db.prepare('SELECT COUNT(*) c FROM ping').get() as { c: number }).c).toBe(0);
    expect(listBranchesNeedingVerdict(db)).toEqual([]); // muted (verdict recorded)
    db.close();
  });

  it('exits 1 for an unknown branch id', async () => {
    const t = await withTempConfigDir();
    cleanup = t.cleanup;
    const db = openDb(dbPath());
    migrate(db);
    db.close();
    expect(await runCiVerdict(argv('999', '--real', '--reason', 'x'))).toBe(1);
  });
});
