import { describe, it, expect, beforeEach } from 'vitest';
import { openDb, migrate, type DB } from '../src/db/db.js';
import { ingestPings } from '../src/pipeline/ingest-pings.js';
import { getPingByThreadKey } from '../src/db/repo.js';
import { FakeGitHub, type FakeConfig } from './fakes/github.js';
import type { NotificationItem, SearchItem, ThreadDetail } from '../src/github/types.js';

const NOW = new Date('2026-05-17T12:00:00Z');
const VIEWER = 'jmchilton';

function db(): DB {
  const d = openDb(':memory:');
  migrate(d);
  return d;
}

function notif(
  over: Partial<NotificationItem> & { repoFullName: string; number: number },
): NotificationItem {
  return {
    threadId: `nt-${over.number}`,
    reason: 'mention',
    repoPrivate: false,
    subjectType: 'Issue',
    subjectApiUrl: `https://api.github.com/repos/${over.repoFullName}/issues/${over.number}`,
    updatedAt: '2026-05-17T10:00:00Z',
    ...over,
  };
}

function thread(
  over: Partial<ThreadDetail> & { owner: string; repo: string; number: number },
): ThreadDetail {
  return {
    nodeId: `NODE_${over.repo}_${over.number}`,
    owner: over.owner,
    repo: over.repo,
    number: over.number,
    type: 'issue',
    title: `Title ${over.number}`,
    htmlUrl: `https://github.com/${over.owner}/${over.repo}/issues/${over.number}`,
    repoFullName: `${over.owner}/${over.repo}`,
    repoPrivate: false,
    comments: [],
    ...over,
  };
}

function run(cfg: Partial<FakeConfig>, d: DB) {
  const client = new FakeGitHub({
    viewer: VIEWER,
    notifications: { status: 200, etag: 'W/"e1"', pollIntervalSec: 60, items: [] },
    search: [],
    threads: {},
    ...cfg,
  });
  return {
    client,
    result: ingestPings({ db: d, client, now: NOW, notifSeedDays: 7, searchSeedDays: 7 }),
  };
}

let d: DB;
beforeEach(() => {
  d = db();
});

describe('public-filter adversarial — nothing private is ever persisted', () => {
  it('drops a private-repo notification before any fetch', async () => {
    const { result, client } = run(
      {
        notifications: {
          status: 200,
          etag: 'e',
          pollIntervalSec: 60,
          items: [notif({ repoFullName: 'o/secret', number: 1, repoPrivate: true })],
        },
      },
      d,
    );
    const s = await result;
    expect(s.droppedPrivate).toBe(1);
    expect(s.created).toBe(0);
    expect(client.threadFetches).toEqual([]); // never even fetched
    expect(d.prepare('SELECT COUNT(*) c FROM ping').get()).toEqual({ c: 0 });
  });

  it('drops when the notification looked public but the thread fetch reveals private', async () => {
    const { result } = run(
      {
        notifications: {
          status: 200,
          etag: 'e',
          pollIntervalSec: 60,
          items: [notif({ repoFullName: 'o/r', number: 2, repoPrivate: false })],
        },
        threads: {
          'o/r#2:issue': thread({ owner: 'o', repo: 'r', number: 2, repoPrivate: true }),
        },
      },
      d,
    );
    const s = await result;
    expect(s.droppedPrivate).toBe(1);
    expect(d.prepare('SELECT COUNT(*) c FROM ping').get()).toEqual({ c: 0 });
  });
});

describe('keying', () => {
  it('a search-only item (no notification) is still fetched and keyed by node_id', async () => {
    const search: SearchItem[] = [
      {
        repoFullName: 'o/r',
        number: 7,
        type: 'issue',
        apiUrl: 'https://api.github.com/repos/o/r/issues/7',
        updatedAt: '2026-05-17T09:00:00Z',
      },
    ];
    const { result, client } = run(
      { search, threads: { 'o/r#7:issue': thread({ owner: 'o', repo: 'r', number: 7 }) } },
      d,
    );
    const s = await result;
    expect(s.created).toBe(1);
    expect(client.threadFetches).toContain('o/r#7:issue');
    expect(getPingByThreadKey(d, 'NODE_r_7')?.github_thread_key).toBe('NODE_r_7');
  });

  it('same thread via notification AND search → one ping (node_id dedup)', async () => {
    const { result } = run(
      {
        notifications: {
          status: 200,
          etag: 'e',
          pollIntervalSec: 60,
          items: [notif({ repoFullName: 'o/r', number: 3 })],
        },
        search: [
          {
            repoFullName: 'o/r',
            number: 3,
            type: 'issue',
            apiUrl: 'https://api.github.com/repos/o/r/issues/3',
            updatedAt: '2026-05-17T09:00:00Z',
          },
        ],
        threads: { 'o/r#3:issue': thread({ owner: 'o', repo: 'r', number: 3 }) },
      },
      d,
    );
    const s = await result;
    expect(s.created).toBe(1);
    expect(d.prepare('SELECT COUNT(*) c FROM ping').get()).toEqual({ c: 1 });
  });
});

describe('resolve-by-reply', () => {
  it('marks handled(reply) when my comment is the latest activity', async () => {
    const { result } = run(
      {
        notifications: {
          status: 200,
          etag: 'e',
          pollIntervalSec: 60,
          items: [notif({ repoFullName: 'o/r', number: 4 })],
        },
        threads: {
          'o/r#4:issue': thread({
            owner: 'o',
            repo: 'r',
            number: 4,
            comments: [
              { author: 'alice', createdAt: '2026-05-17T08:00:00Z' },
              { author: VIEWER, createdAt: '2026-05-17T11:30:00Z' },
            ],
          }),
        },
      },
      d,
    );
    const s = await result;
    expect(s.resolvedByReply).toBe(1);
    const p = getPingByThreadKey(d, 'NODE_r_4')!;
    expect(p.state).toBe('handled');
    expect(p.handled_via).toBe('reply');
  });

  it('stays open when someone else has the latest comment', async () => {
    const { result } = run(
      {
        notifications: {
          status: 200,
          etag: 'e',
          pollIntervalSec: 60,
          items: [notif({ repoFullName: 'o/r', number: 5 })],
        },
        threads: {
          'o/r#5:issue': thread({
            owner: 'o',
            repo: 'r',
            number: 5,
            comments: [
              { author: VIEWER, createdAt: '2026-05-17T08:00:00Z' },
              { author: 'bob', createdAt: '2026-05-17T11:30:00Z' },
            ],
          }),
        },
      },
      d,
    );
    await result;
    expect(getPingByThreadKey(d, 'NODE_r_5')!.state).toBe('open');
  });
});

describe('resolve-by-reply — mention pinning (plan §4.2, requirements §7.2)', () => {
  const M = (n: number, extra: Partial<ThreadDetail> = {}) => ({
    notifications: {
      status: 200 as const,
      etag: 'e',
      pollIntervalSec: 60,
      items: [notif({ repoFullName: 'o/r', number: n })],
    },
    threads: {
      [`o/r#${n}:issue`]: thread({ owner: 'o', repo: 'r', number: n, ...extra }),
    },
  });

  it('resolves when I replied after the pinned mention even if a third party commented later', async () => {
    // The exact divergence finding #2 was about: alice @-mentions me, I reply,
    // then bob comments (no mention). Last-word heuristic left this open;
    // pinning the mention makes my reply-after-the-mention resolve it.
    const { result } = run(
      M(40, {
        comments: [
          { author: 'alice', createdAt: '2026-05-17T10:00:00Z', body: 'hey @jmchilton thoughts?' },
          { author: VIEWER, createdAt: '2026-05-17T11:00:00Z', body: 'looks good' },
          { author: 'bob', createdAt: '2026-05-17T12:00:00Z', body: 'unrelated chatter' },
        ],
      }),
      d,
    );
    const s = await result;
    expect(s.resolvedByReply).toBe(1);
    expect(getPingByThreadKey(d, 'NODE_r_40')!.state).toBe('handled');
  });

  it('stays open when a newer mention is unanswered, even though I replied to an older one', async () => {
    const { result } = run(
      M(41, {
        comments: [
          { author: 'alice', createdAt: '2026-05-17T08:00:00Z', body: 'ping @jmchilton' },
          { author: VIEWER, createdAt: '2026-05-17T09:00:00Z', body: 'done' },
          { author: 'carol', createdAt: '2026-05-17T10:00:00Z', body: 'and @jmchilton this too?' },
        ],
      }),
      d,
    );
    await result;
    expect(getPingByThreadKey(d, 'NODE_r_41')!.state).toBe('open');
  });

  it('resolves when the mention is in the issue body and I commented after', async () => {
    const { result } = run(
      M(42, {
        author: 'alice',
        createdAt: '2026-05-17T07:00:00Z',
        body: 'cc @jmchilton please review',
        comments: [{ author: VIEWER, createdAt: '2026-05-17T08:00:00Z', body: 'on it' }],
      }),
      d,
    );
    const s = await result;
    expect(s.resolvedByReply).toBe(1);
    expect(getPingByThreadKey(d, 'NODE_r_42')!.state).toBe('handled');
  });

  it('stays open when mentioned but I only commented before the mention', async () => {
    const { result } = run(
      M(43, {
        comments: [
          { author: VIEWER, createdAt: '2026-05-17T09:00:00Z', body: 'early note' },
          { author: 'alice', createdAt: '2026-05-17T10:00:00Z', body: '@jmchilton ping' },
        ],
      }),
      d,
    );
    await result;
    expect(getPingByThreadKey(d, 'NODE_r_43')!.state).toBe('open');
  });

  it('does not treat a self-authored @mention as the ping', async () => {
    // I @-mention myself; only alice's later non-mention comment exists.
    // No external mention → fall back to last-word (alice latest) → open.
    const { result } = run(
      M(44, {
        comments: [
          { author: VIEWER, createdAt: '2026-05-17T09:00:00Z', body: 'note to @jmchilton self' },
          { author: 'alice', createdAt: '2026-05-17T10:00:00Z', body: 'thanks' },
        ],
      }),
      d,
    );
    await result;
    expect(getPingByThreadKey(d, 'NODE_r_44')!.state).toBe('open');
  });
});

describe('idempotency & reopen', () => {
  it('running ingest twice over identical data creates no duplicate', async () => {
    const cfg: Partial<FakeConfig> = {
      notifications: {
        status: 200,
        etag: 'e',
        pollIntervalSec: 60,
        items: [notif({ repoFullName: 'o/r', number: 6 })],
      },
      threads: { 'o/r#6:issue': thread({ owner: 'o', repo: 'r', number: 6 }) },
    };
    const s1 = await run(cfg, d).result;
    expect(s1.created).toBe(1);
    const s2 = await run(cfg, d).result;
    expect(s2.created).toBe(0);
    expect(d.prepare('SELECT COUNT(*) c FROM ping').get()).toEqual({ c: 1 });
  });

  it('a new mention after a handled ping reopens it', async () => {
    // First: thread where I replied last → handled.
    await run(
      {
        notifications: {
          status: 200,
          etag: 'e',
          pollIntervalSec: 60,
          items: [notif({ repoFullName: 'o/r', number: 8 })],
        },
        threads: {
          'o/r#8:issue': thread({
            owner: 'o',
            repo: 'r',
            number: 8,
            comments: [{ author: VIEWER, createdAt: '2026-05-17T09:00:00Z' }],
          }),
        },
      },
      d,
    ).result;
    expect(getPingByThreadKey(d, 'NODE_r_8')!.state).toBe('handled');

    // Later run: someone @mentions again — newer non-viewer activity.
    const later = new Date('2026-05-18T12:00:00Z');
    const client = new FakeGitHub({
      viewer: VIEWER,
      notifications: {
        status: 200,
        etag: 'e2',
        pollIntervalSec: 60,
        items: [notif({ repoFullName: 'o/r', number: 8, updatedAt: '2026-05-18T10:00:00Z' })],
      },
      search: [],
      threads: {
        'o/r#8:issue': thread({
          owner: 'o',
          repo: 'r',
          number: 8,
          comments: [
            { author: VIEWER, createdAt: '2026-05-17T09:00:00Z' },
            { author: 'carol', createdAt: '2026-05-18T09:30:00Z' },
          ],
        }),
      },
    });
    const s = await ingestPings({ db: d, client, now: later, notifSeedDays: 7, searchSeedDays: 7 });
    expect(s.reopened).toBe(1);
    const p = getPingByThreadKey(d, 'NODE_r_8')!;
    expect(p.state).toBe('open');
    expect(p.handled_at).toBeNull();
  });
});

describe('visibility-flip purge', () => {
  it('purges all pings for a repo that has flipped private', async () => {
    await run(
      {
        notifications: {
          status: 200,
          etag: 'e',
          pollIntervalSec: 60,
          items: [notif({ repoFullName: 'o/r', number: 9 })],
        },
        threads: { 'o/r#9:issue': thread({ owner: 'o', repo: 'r', number: 9 }) },
      },
      d,
    ).result;
    expect(d.prepare('SELECT COUNT(*) c FROM ping').get()).toEqual({ c: 1 });

    const s = await run(
      {
        threads: { 'o/r#9:issue': thread({ owner: 'o', repo: 'r', number: 9 }) },
        repoVisibility: { 'o/r': { private: true } },
      },
      d,
    ).result;
    expect(s.purgedRepos).toEqual(['o/r']);
    expect(s.purgedPings).toBe(1);
    expect(d.prepare('SELECT COUNT(*) c FROM ping').get()).toEqual({ c: 0 });
  });
});

describe('notifications 304', () => {
  it('contributes no candidates on 304 but search still runs', async () => {
    const { result } = run(
      {
        notifications: { status: 304, etag: 'e', pollIntervalSec: 60, items: [] },
        search: [
          {
            repoFullName: 'o/r',
            number: 11,
            type: 'pr',
            apiUrl: 'https://api.github.com/repos/o/r/pulls/11',
            updatedAt: '2026-05-17T09:00:00Z',
          },
        ],
        threads: { 'o/r#11:pr': thread({ owner: 'o', repo: 'r', number: 11, type: 'pr' }) },
      },
      d,
    );
    const s = await result;
    expect(s.notificationsStatus).toBe(304);
    expect(s.created).toBe(1);
  });
});
