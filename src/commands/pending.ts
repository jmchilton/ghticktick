import { ensureConfigDir, dbPath } from '../config/paths.js';
import { openDb, migrate } from '../db/db.js';
import { buildPending } from '../pipeline/pending.js';
import { log } from '../log.js';

// `ghtt pending [--json]` — idempotent on-demand re-query of the OpenClaw
// worklist (decision Q2). Read-only.
export async function runPending(argv: string[]): Promise<number> {
  await ensureConfigDir();
  const db = openDb(dbPath());
  migrate(db);
  try {
    const pending = buildPending(db);
    if (argv.includes('--json')) {
      log.line(JSON.stringify(pending));
    } else {
      log.line(
        `enrich candidates: ${pending.enrichCandidates.length} · ` +
          `verdict candidates: ${pending.verdictCandidates.length}`,
      );
      for (const c of pending.enrichCandidates)
        log.line(`  enrich ${c.pingId}  ${c.readableRef}  ${c.title}`);
      for (const c of pending.verdictCandidates)
        log.line(`  verdict ${c.branchId}  ${c.repo} ${c.branch}@${c.headSha.slice(0, 8)}`);
    }
    return 0;
  } finally {
    db.close();
  }
}
