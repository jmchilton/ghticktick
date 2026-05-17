import { describe, it, expect, beforeEach } from 'vitest';
import { openDb, migrate, type DB } from '../src/db/db.js';
import { upsertPing, getPingByThreadKey, getTicktickLink } from '../src/db/repo.js';
import { syncTickTick } from '../src/pipeline/ticktick-sync.js';
import { FakeTickTick } from './fakes/ticktick.js';

const NOW = new Date('2026-05-17T12:00:00Z');

function db(): DB {
  const d = openDb(':memory:');
  migrate(d);
  return d;
}

function seedPing(d: DB, key: string, activityAt: string): number {
  return upsertPing(d, {
    source: 'notification',
    githubThreadKey: key,
    readableRef: `o/r#1:issue`,
    repo: 'o/r',
    type: 'issue',
    reason: 'mention',
    title: `T ${key}`,
    url: `https://github.com/o/r/issues/1`,
    activityAt,
    seenAt: activityAt,
  }).id;
}

const cfg = { ticktickProjectName: 'GitHub', resolvedTicktickProjectId: null };

async function runSync(d: DB, client: FakeTickTick, now = NOW, persisted: string[] = []) {
  return syncTickTick({
    db: d,
    client,
    cfg: { ...cfg },
    now,
    persistProjectId: async (id) => {
      persisted.push(id);
    },
  });
}

let d: DB;
beforeEach(() => {
  d = db();
});

describe('create + idempotency', () => {
  it('creates a task for an open ping, then is a no-op on rerun', async () => {
    seedPing(d, 'K1', '2026-05-17T10:00:00Z');
    const c = new FakeTickTick();

    const s1 = await runSync(d, c);
    expect(s1.created).toBe(1);
    expect(c.tasks).toHaveLength(1);
    const link = getTicktickLink(d, 1)!;
    expect(link.ticktick_task_id).toBe(c.tasks[0]!.id);

    const s2 = await runSync(d, c);
    expect(s2).toMatchObject({ created: 0, updated: 0, reopened: 0, completionsDetected: 0 });
    expect(c.tasks).toHaveLength(1); // no duplicate
  });

  it('auto-creates the project and persists its id', async () => {
    seedPing(d, 'K1', '2026-05-17T10:00:00Z');
    const c = new FakeTickTick();
    const persisted: string[] = [];
    const s = await runSync(d, c, NOW, persisted);
    expect(persisted).toEqual([s.projectId]);
    expect(c.calls).toContain('createProject:GitHub');
  });
});

describe('completion → handled', () => {
  it('a completed task (completion ≥ last activity) resolves the ping', async () => {
    seedPing(d, 'K1', '2026-05-17T10:00:00Z');
    const c = new FakeTickTick();
    await runSync(d, c);
    const taskId = c.tasks[0]!.id;

    c.complete(taskId, '2026-05-17T11:00:00Z'); // after last activity
    const s = await runSync(d, c, new Date('2026-05-17T13:00:00Z'));
    expect(s.completionsDetected).toBe(1);
    const p = getPingByThreadKey(d, 'K1')!;
    expect(p.state).toBe('handled');
    expect(p.handled_via).toBe('ticktick');
  });
});

describe('reopen', () => {
  it('a ping reopened by newer activity reactivates its completed task', async () => {
    seedPing(d, 'K1', '2026-05-17T10:00:00Z');
    const c = new FakeTickTick();
    await runSync(d, c);
    const taskId = c.tasks[0]!.id;

    // User completes the task → ping handled.
    c.complete(taskId, '2026-05-17T11:00:00Z');
    await runSync(d, c, new Date('2026-05-17T12:00:00Z'));
    expect(getPingByThreadKey(d, 'K1')!.state).toBe('handled');

    // New mention: thread activity now newer than the completion → ping reopens.
    seedPing(d, 'K1', '2026-05-18T09:00:00Z');
    expect(getPingByThreadKey(d, 'K1')!.state).toBe('open');

    const s = await runSync(d, c, new Date('2026-05-18T12:00:00Z'));
    expect(s.completionsDetected).toBe(0); // stale completion must NOT re-resolve
    expect(s.reopened).toBe(1);
    expect(c.tasks[0]!.status).toBe(0); // task reactivated
    expect(getPingByThreadKey(d, 'K1')!.state).toBe('open');
  });
});

describe('vanished task', () => {
  it('recreates the task when the mapping points at a missing task', async () => {
    seedPing(d, 'K1', '2026-05-17T10:00:00Z');
    const c = new FakeTickTick();
    await runSync(d, c);
    const oldId = c.tasks[0]!.id;

    c.tasks = []; // task disappeared in TickTick
    const s = await runSync(d, c, new Date('2026-05-17T13:00:00Z'));
    expect(s.created).toBe(1);
    expect(c.tasks).toHaveLength(1);
    expect(getTicktickLink(d, 1)!.ticktick_task_id).not.toBe(oldId);
  });
});
