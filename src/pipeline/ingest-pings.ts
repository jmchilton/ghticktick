import type { DB } from '../db/db.js';
import type { GitHubClient, NotificationItem, SearchItem } from '../github/types.js';
import { isPublic } from '../github/public-filter.js';
import { isResolvedByReply } from '../github/mentions.js';
import {
  computeNotificationsRequest,
  nextNotificationsCursor,
} from '../github/notifications-cursor.js';
import { buildMentionsQuery } from '../github/search-window.js';
import { parseSubjectApiUrl, refKey, type ThreadRef } from '../github/refs.js';
import { buildThreadKey, buildReadableRef } from '../domain/keys.js';
import {
  upsertPing,
  markHandled,
  getSyncState,
  setSyncState,
  listTrackedRepoFullNames,
  purgeRepo,
  type UpsertAction,
} from '../db/repo.js';

// MVP flows reason=mention only (decision Q9). The reason column accommodates
// review_requested/assign for future phases; they are not ingested in MVP.
const MVP_REASONS = new Set(['mention']);

const K = {
  notifSince: 'notifications.since',
  notifEtag: 'notifications.etag',
  searchLastRun: 'search.mentions.lastRun',
  lastRun: 'sync.lastRun',
};

export interface IngestSummary {
  notificationsStatus: 200 | 304;
  created: number;
  updated: number;
  reopened: number;
  resolvedByReply: number;
  droppedPrivate: number;
  purgedRepos: string[];
  purgedPings: number;
}

export interface IngestOptions {
  db: DB;
  client: GitHubClient;
  now: Date;
  notifSeedDays: number;
  searchSeedDays: number;
}

export async function ingestPings(opts: IngestOptions): Promise<IngestSummary> {
  const { db, client, now } = opts;
  const viewer = (await client.getViewerLogin()).toLowerCase();
  const summary: IngestSummary = {
    notificationsStatus: 200,
    created: 0,
    updated: 0,
    reopened: 0,
    resolvedByReply: 0,
    droppedPrivate: 0,
    purgedRepos: [],
    purgedPings: 0,
  };

  // ---- Notifications (conditional, incremental) ----
  const cursor = {
    since: getSyncState(db, K.notifSince),
    etag: getSyncState(db, K.notifEtag),
  };
  const req = computeNotificationsRequest(cursor, now, opts.notifSeedDays);
  const notif = await client.listNotifications({
    ...(req.since ? { since: req.since } : {}),
    ...(req.etag ? { etag: req.etag } : {}),
  });
  summary.notificationsStatus = notif.status;

  // Source map keyed by ref; remembers origin (notification preferred) + updatedAt.
  const candidates = new Map<
    string,
    { ref: ThreadRef; source: 'notification' | 'search'; updatedAt: string }
  >();

  const notifItems: NotificationItem[] = notif.status === 200 ? notif.items : [];
  for (const n of notifItems) {
    if (!MVP_REASONS.has(n.reason)) continue;
    // Cheap early privacy pre-filter (authoritative re-check happens on thread fetch).
    if (!isPublic({ private: n.repoPrivate })) {
      summary.droppedPrivate++;
      continue;
    }
    const ref = parseSubjectApiUrl(n.subjectApiUrl);
    if (!ref) continue;
    candidates.set(refKey(ref), { ref, source: 'notification', updatedAt: n.updatedAt });
  }

  // ---- Search reconcile (windowed mentions:@me) ----
  const sQuery = buildMentionsQuery(
    { lastRun: getSyncState(db, K.searchLastRun) },
    now,
    opts.searchSeedDays,
  );
  const searchItems: SearchItem[] = await client.searchIssues(sQuery);
  for (const s of searchItems) {
    const [owner, repo] = s.repoFullName.split('/');
    if (!owner || !repo) continue;
    const ref: ThreadRef = {
      owner,
      repo,
      repoFullName: s.repoFullName,
      number: s.number,
      type: s.type,
    };
    const key = refKey(ref);
    if (!candidates.has(key)) {
      candidates.set(key, { ref, source: 'search', updatedAt: s.updatedAt });
    }
  }

  // ---- Single thread fetch per ref → authoritative filter → upsert ----
  for (const { ref, source, updatedAt } of candidates.values()) {
    const thread = await client.getThread({
      owner: ref.owner,
      repo: ref.repo,
      number: ref.number,
      type: ref.type,
    });

    // AUTHORITATIVE public filter — nothing private is ever persisted.
    if (!isPublic({ private: thread.repoPrivate })) {
      summary.droppedPrivate++;
      continue;
    }

    const activityAt = latestActivity(
      thread.comments.map((c) => c.createdAt),
      updatedAt,
    );
    const { id, action } = upsertPing(db, {
      source,
      githubThreadKey: buildThreadKey(thread.nodeId),
      readableRef: buildReadableRef({
        owner: ref.owner,
        repo: ref.repo,
        number: ref.number,
        type: ref.type,
      }),
      repo: thread.repoFullName,
      type: ref.type,
      reason: 'mention',
      title: thread.title,
      url: thread.htmlUrl,
      activityAt,
      seenAt: now.toISOString(),
    });
    tally(summary, action);

    // Resolve-by-reply: I replied after the pinned @mention (plan §4.2).
    if (isResolvedByReply(thread, viewer)) {
      if (markHandled(db, id, 'reply', now.toISOString())) summary.resolvedByReply++;
    }
  }

  // ---- Visibility-flip purge (requirements §1 defense) ----
  for (const repo of listTrackedRepoFullNames(db)) {
    const vis = await client.getRepoVisibility(repo);
    if (vis === 'gone' || vis.private !== false) {
      const n = purgeRepo(db, repo);
      summary.purgedRepos.push(repo);
      summary.purgedPings += n;
    }
  }

  // ---- Persist cursors ----
  const nextCursor = nextNotificationsCursor(
    cursor,
    { status: notif.status, etag: notif.etag },
    now,
  );
  if (nextCursor.since) setSyncState(db, K.notifSince, nextCursor.since);
  if (nextCursor.etag) setSyncState(db, K.notifEtag, nextCursor.etag);
  setSyncState(db, K.searchLastRun, now.toISOString());
  setSyncState(db, K.lastRun, now.toISOString());

  return summary;
}

function latestActivity(commentTimes: string[], fallback: string): string {
  let m = fallback;
  for (const t of commentTimes) if (t > m) m = t;
  return m;
}

function tally(s: IngestSummary, action: UpsertAction): void {
  if (action === 'created') s.created++;
  else if (action === 'updated') s.updated++;
  else if (action === 'reopened') s.reopened++;
}
