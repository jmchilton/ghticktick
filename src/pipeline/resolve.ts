import type { DB } from '../db/db.js';
import { getPingById, markHandled } from '../db/repo.js';

/**
 * Manual force-close escape hatch (requirements §5/§7). Marks an open ping
 * handled(manual) in SQLite — the single writer. Idempotent: already-handled
 * → false. Unknown id → throws.
 */
export function resolvePing(db: DB, pingId: number, now: Date): boolean {
  if (!getPingById(db, pingId)) throw new Error(`resolve: no ping with id ${pingId}`);
  return markHandled(db, pingId, 'manual', now.toISOString());
}
