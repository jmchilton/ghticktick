// Pure cursor logic for GET /notifications (requirements §6): first-ever run
// seeds N days back, then strictly incremental via `since` + ETag.

export interface NotificationsCursor {
  since: string | undefined;
  etag: string | undefined;
}

export interface NotificationsRequest {
  since: string;
  etag: string | undefined;
}

export function computeNotificationsRequest(
  cursor: NotificationsCursor,
  now: Date,
  seedDays: number,
): NotificationsRequest {
  if (cursor.since && cursor.since.trim()) {
    return { since: cursor.since, etag: cursor.etag };
  }
  const seeded = new Date(now.getTime() - seedDays * 24 * 60 * 60 * 1000);
  return { since: seeded.toISOString(), etag: cursor.etag };
}

/**
 * Next persisted cursor. On 200 advance `since` to poll time and store the
 * fresh ETag; on 304 nothing changed → keep the prior cursor untouched.
 */
export function nextNotificationsCursor(
  prev: NotificationsCursor,
  result: { status: 200 | 304; etag: string | undefined },
  now: Date,
): NotificationsCursor {
  if (result.status === 304) return prev;
  return { since: now.toISOString(), etag: result.etag ?? prev.etag };
}
