import { ensureConfigDir, dbPath } from '../config/paths.js';
import { openDb, migrate } from '../db/db.js';
import { resolvePing } from '../pipeline/resolve.js';
import { log } from '../log.js';

// `ghtt resolve <ping-id>` — manual force-close (§5). SQLite only (single
// writer); the next `sync` regenerates the dashboard.
export async function runResolve(argv: string[]): Promise<number> {
  const id = Number(argv[3]);
  if (!Number.isInteger(id) || id <= 0) {
    log.error('usage: ghtt resolve <ping-id>');
    return 2;
  }

  await ensureConfigDir();
  const db = openDb(dbPath());
  migrate(db);
  try {
    let changed: boolean;
    try {
      changed = resolvePing(db, id, new Date());
    } catch (err) {
      log.error(err instanceof Error ? err.message : String(err));
      return 1;
    }
    log.line(changed ? `resolved ping ${id} (manual)` : `ping ${id} already handled (no-op)`);
    return 0;
  } finally {
    db.close();
  }
}
