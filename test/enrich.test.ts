import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { promises as fs } from 'node:fs';
import { openDb, migrate, type DB } from '../src/db/db.js';
import { upsertPing, getResearchDoc } from '../src/db/repo.js';
import { syncTickTick } from '../src/pipeline/ticktick-sync.js';
import { enrichPing } from '../src/enrich/enrich.js';
import { FakeTickTick } from './fakes/ticktick.js';
import { withTempConfigDir } from './helpers.js';

const NOW = new Date('2026-05-17T12:00:00Z');
const BASE = 'https://github.jmchilton.net';

function db(): DB {
  const d = openDb(':memory:');
  migrate(d);
  return d;
}

function seedPing(d: DB, key: string, activityAt: string): number {
  return upsertPing(d, {
    source: 'notification',
    githubThreadKey: key,
    readableRef: 'o/r#1:issue',
    repo: 'o/r',
    type: 'issue',
    reason: 'mention',
    title: `T ${key}`,
    url: 'https://github.com/o/r/issues/1',
    activityAt,
    seenAt: activityAt,
  }).id;
}

const ttCfg = { ticktickProjectName: 'GitHub', resolvedTicktickProjectId: null };
const runTT = (d: DB, c: FakeTickTick, now = NOW) =>
  syncTickTick({ db: d, client: c, cfg: { ...ttCfg }, now, persistProjectId: async () => {} });

let d: DB;
let cleanup: () => Promise<void>;
beforeEach(async () => {
  d = db();
  ({ cleanup } = await withTempConfigDir());
});
afterEach(async () => {
  await cleanup();
});

describe('enrichPing', () => {
  it('writes canonical md, records path+url, relinks the TickTick task body', async () => {
    const pid = seedPing(d, 'NODEx', '2026-05-17T10:00:00Z');
    const c = new FakeTickTick();
    await runTT(d, c);
    const taskId = c.tasks[0]!.id;

    const res = await enrichPing({
      db: d,
      pingId: pid,
      markdown: '# Findings\n\nThis is **real**.',
      publicBaseUrl: BASE,
      ticktick: c,
      now: NOW,
    });

    expect(res.publicUrl).toBe(`${BASE}/research/NODEx.html`);
    expect(await fs.readFile(res.mdPath, 'utf8')).toContain('# Findings');

    const doc = getResearchDoc(d, pid)!;
    expect(doc.md_path).toBe(res.mdPath);
    expect(doc.public_url).toBe(res.publicUrl);

    expect(res.relinked).toBe(true);
    expect(c.bodies.get(taskId)).toContain(res.publicUrl);
  });

  it('is idempotent on ping_id: re-enrich overwrites md, single research_doc row', async () => {
    const pid = seedPing(d, 'NODEx', '2026-05-17T10:00:00Z');
    const c = new FakeTickTick();
    await runTT(d, c);

    await enrichPing({
      db: d,
      pingId: pid,
      markdown: 'v1',
      publicBaseUrl: BASE,
      ticktick: c,
      now: NOW,
    });
    await enrichPing({
      db: d,
      pingId: pid,
      markdown: 'v2',
      publicBaseUrl: BASE,
      ticktick: c,
      now: NOW,
    });

    const rows = d.prepare('SELECT COUNT(*) c FROM research_doc').get() as { c: number };
    expect(rows.c).toBe(1);
    expect(await fs.readFile(getResearchDoc(d, pid)!.md_path, 'utf8')).toBe('v2');
  });

  it('rejects an unknown ping id', async () => {
    await expect(
      enrichPing({ db: d, pingId: 999, markdown: 'x', publicBaseUrl: BASE, now: NOW }),
    ).rejects.toThrow(/ping/i);
  });

  it('succeeds without TickTick (relink skipped) when no link exists', async () => {
    const pid = seedPing(d, 'NODEx', '2026-05-17T10:00:00Z');
    const res = await enrichPing({
      db: d,
      pingId: pid,
      markdown: 'no task yet',
      publicBaseUrl: BASE,
      now: NOW,
    });
    expect(res.relinked).toBe(false);
    expect(getResearchDoc(d, pid)).toBeDefined();
  });
});

describe('ticktick-sync keeps the research link after enrich', () => {
  it('a later sync rewrite still includes the research URL in the task body', async () => {
    const pid = seedPing(d, 'NODEx', '2026-05-17T10:00:00Z');
    const c = new FakeTickTick();
    await runTT(d, c);
    const taskId = c.tasks[0]!.id;

    const { publicUrl } = await enrichPing({
      db: d,
      pingId: pid,
      markdown: 'r',
      publicBaseUrl: BASE,
      ticktick: c,
      now: NOW,
    });

    // New thread activity forces ticktick-sync to rewrite the task body.
    seedPing(d, 'NODEx', '2026-05-18T09:00:00Z');
    await runTT(d, c, new Date('2026-05-18T12:00:00Z'));

    expect(c.bodies.get(taskId)).toContain(publicUrl);
  });
});
