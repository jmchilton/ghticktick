import { ensureConfigDir, dbPath } from '../config/paths.js';
import { openDb, migrate } from '../db/db.js';
import { getBranch, recordCiVerdict } from '../db/repo.js';
import { spawnCiPing } from '../pipeline/spawn-ci-ping.js';
import { log } from '../log.js';

export interface CiVerdictArgs {
  branchId: number;
  verdict: 'real' | 'noise';
  reason: string;
}

/** Parse `ghtt ci-verdict <branch-id> --real|--noise --reason <text>`. */
export function parseCiVerdictArgs(argv: string[]): CiVerdictArgs | { error: string } {
  const branchId = Number(argv[3]);
  if (!Number.isInteger(branchId) || branchId <= 0) {
    return { error: 'usage: ghtt ci-verdict <branch-id> --real|--noise --reason <text>' };
  }
  const rest = argv.slice(4);
  const real = rest.includes('--real');
  const noise = rest.includes('--noise');
  if (real === noise) return { error: 'exactly one of --real or --noise is required' };

  let reason = '';
  const ri = rest.indexOf('--reason');
  if (ri >= 0 && rest[ri + 1]) reason = rest[ri + 1]!;
  else {
    const eq = rest.find((a) => a.startsWith('--reason='));
    if (eq) reason = eq.slice('--reason='.length);
  }
  if (!reason.trim()) return { error: '--reason <text> is required' };

  return { branchId, verdict: real ? 'real' : 'noise', reason: reason.trim() };
}

export async function runCiVerdict(argv: string[]): Promise<number> {
  const parsed = parseCiVerdictArgs(argv);
  if ('error' in parsed) {
    log.error(parsed.error);
    return 2;
  }

  await ensureConfigDir();
  const db = openDb(dbPath());
  migrate(db);
  try {
    const branch = getBranch(db, parsed.branchId);
    if (!branch) {
      log.error(`no branch with id ${parsed.branchId}`);
      return 1;
    }
    const now = new Date();
    recordCiVerdict(
      db,
      branch.id,
      branch.head_sha,
      parsed.verdict,
      parsed.reason,
      now.toISOString(),
    );
    if (parsed.verdict === 'real') {
      const action = spawnCiPing(db, branch, now);
      log.line(`recorded real verdict; ci ping ${action} for ${branch.repo}@${branch.head_sha}`);
    } else {
      log.line(`recorded noise verdict for ${branch.repo}@${branch.head_sha} (muted, no task)`);
    }
    return 0;
  } finally {
    db.close();
  }
}
