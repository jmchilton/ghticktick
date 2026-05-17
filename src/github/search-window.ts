// Pure: bound the `mentions:@me` reconcile (plan §4.2, decision Q5) by
// updated:>=last_run; first ever run looks back seedDays. A small lookback
// buffer avoids boundary misses between runs.

const BUFFER_MS = 60 * 60 * 1000; // 1h

export function buildMentionsQuery(
  cursor: { lastRun: string | undefined },
  now: Date,
  seedDays: number,
): string {
  const fromMs =
    cursor.lastRun && cursor.lastRun.trim()
      ? new Date(cursor.lastRun).getTime() - BUFFER_MS
      : now.getTime() - seedDays * 24 * 60 * 60 * 1000;
  const from = new Date(fromMs).toISOString();
  return `mentions:@me updated:>=${from}`;
}
