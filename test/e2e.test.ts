import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb, migrate, type DB } from '../src/db/db.js';
import { ingestPings } from '../src/pipeline/ingest-pings.js';
import { trackBranches } from '../src/pipeline/branch-track.js';
import { syncTickTick } from '../src/pipeline/ticktick-sync.js';
import { spawnCiPing } from '../src/pipeline/spawn-ci-ping.js';
import { buildPending } from '../src/pipeline/pending.js';
import { resolvePing } from '../src/pipeline/resolve.js';
import { renderSite } from '../src/site/render.js';
import { recordCiVerdict, getBranch, getPingByThreadKey } from '../src/db/repo.js';
import { FakeGitHub, type FakeConfig } from './fakes/github.js';
import { FakeTickTick } from './fakes/ticktick.js';
import { withTempConfigDir } from './helpers.js';
import type { ThreadDetail } from '../src/github/types.js';

const NOW = new Date('2026-05-17T12:00:00Z');
const VIEWER = 'jmchilton';

function thread(o: { owner: string; repo: string; n: number; priv: boolean }): ThreadDetail {
  return {
    nodeId: `NODE_${o.repo}_${o.n}`,
    owner: o.owner,
    repo: o.repo,
    number: o.n,
    type: 'issue',
    title: `Issue ${o.n} in ${o.repo}`,
    htmlUrl: `https://github.com/${o.owner}/${o.repo}/issues/${o.n}`,
    repoFullName: `${o.owner}/${o.repo}`,
    repoPrivate: o.priv,
    comments: [{ author: 'alice', createdAt: '2026-05-17T10:00:00Z', body: `ping @${VIEWER}` }],
  };
}

function fixture(): FakeConfig {
  return {
    viewer: VIEWER,
    notifications: {
      status: 200,
      etag: 'e1',
      pollIntervalSec: 60,
      items: [
        {
          threadId: 'n1',
          reason: 'mention',
          repoFullName: 'octo/pub',
          repoPrivate: false,
          subjectType: 'Issue',
          subjectApiUrl: 'https://api.github.com/repos/octo/pub/issues/1',
          updatedAt: '2026-05-17T10:00:00Z',
        },
        {
          threadId: 'n2',
          reason: 'mention',
          repoFullName: 'corp/secret',
          repoPrivate: true, // MUST be dropped at the boundary
          subjectType: 'Issue',
          subjectApiUrl: 'https://api.github.com/repos/corp/secret/issues/9',
          updatedAt: '2026-05-17T10:00:00Z',
        },
      ],
    },
    search: [],
    threads: {
      'octo/pub#1:issue': thread({ owner: 'octo', repo: 'pub', n: 1, priv: false }),
      'corp/secret#9:issue': thread({ owner: 'corp', repo: 'secret', n: 9, priv: true }),
    },
    pushEvents: [
      {
        repoFullName: 'octo/pub',
        branch: 'feat/x',
        headSha: 'deadbeef',
        pushedAt: '2026-05-17T09:00:00Z',
      },
    ],
    ciAggregates: { 'octo/pub@deadbeef': { total: 3, allConcluded: true, failed: true } },
  };
}

let d: DB;
let docRoot: string;
let tmp: string;
let cleanup: () => Promise<void>;

beforeEach(async () => {
  d = openDb(':memory:');
  migrate(d);
  ({ cleanup } = await withTempConfigDir());
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ghtt-e2e-'));
  docRoot = path.join(tmp, 'www');
});
afterEach(async () => {
  await cleanup();
  await fs.rm(tmp, { recursive: true, force: true });
});

const render = () =>
  renderSite(d, {
    docRoot,
    publicBaseUrl: 'https://github.jmchilton.net',
    ticktickHost: 'ticktick',
    resolvedTicktickProjectId: null,
    now: NOW,
  });

async function fullSync(gh: FakeGitHub, tt: FakeTickTick) {
  await ingestPings({ db: d, client: gh, now: NOW, notifSeedDays: 7, searchSeedDays: 7 });
  await trackBranches({ db: d, client: gh, now: NOW, lookbackDays: 14 });
  await syncTickTick({
    db: d,
    client: tt,
    cfg: { ticktickProjectName: 'GitHub', resolvedTicktickProjectId: null },
    now: NOW,
    persistProjectId: async () => {},
  });
  await render();
}

describe('end-to-end (fixtures): ingest → branch → TickTick → site → pending', () => {
  it('drops private data, creates a task, renders the site, surfaces the worklist', async () => {
    const gh = new FakeGitHub(fixture());
    const tt = new FakeTickTick();
    await fullSync(gh, tt);

    // Privacy: only the public thread persisted.
    expect(getPingByThreadKey(d, 'NODE_pub_1')).toBeDefined();
    expect(getPingByThreadKey(d, 'NODE_secret_9')).toBeUndefined();

    // TickTick task created for the public ping.
    expect(tt.tasks).toHaveLength(1);

    // Site rendered; public data present, private repo name absent anywhere.
    const html = await fs.readFile(path.join(docRoot, 'index.html'), 'utf8');
    expect(html).toContain('Issue 1 in pub');
    expect(html).toContain('feat/x');
    expect(html).not.toContain('corp/secret');
    expect(html).not.toContain('Issue 9');

    // Worklist: the public ping is an enrich candidate; the failed branch needs a verdict.
    const pending = buildPending(d);
    expect(pending.enrichCandidates.map((c) => c.title)).toContain('Issue 1 in pub');
    expect(pending.verdictCandidates).toHaveLength(1);
    expect(pending.verdictCandidates[0]!.branch).toBe('feat/x');
  });

  it('ci-verdict real → spawns a ci ping; resolve → moves to recently-resolved; rerun is idempotent', async () => {
    const gh = new FakeGitHub(fixture());
    const tt = new FakeTickTick();
    await fullSync(gh, tt);

    const branch = getBranch(d, buildPending(d).verdictCandidates[0]!.branchId)!;
    recordCiVerdict(
      d,
      branch.id,
      branch.head_sha,
      'real',
      'genuine compile error',
      NOW.toISOString(),
    );
    const action = spawnCiPing(d, branch, NOW);
    expect(action).toBe('created');
    expect(getPingByThreadKey(d, 'ci:octo/pub@deadbeef')).toBeDefined();
    // Branch now has a verdict → no longer a verdict candidate.
    expect(buildPending(d).verdictCandidates).toHaveLength(0);

    // Manual resolve of the mention ping → recently-resolved on the dashboard.
    const ping = getPingByThreadKey(d, 'NODE_pub_1')!;
    expect(resolvePing(d, ping.id, NOW)).toBe(true);
    await render();
    const html = await fs.readFile(path.join(docRoot, 'index.html'), 'utf8');
    expect(html).toContain('Recently resolved');
    expect(html).toContain('resolved via manual');

    // The `real` CI verdict's ping legitimately becomes its own task (§9):
    // after a sync there are 2 tasks (mention + CI). Idempotency = a further
    // identical pass adds no pings and no tasks.
    await fullSync(new FakeGitHub(fixture()), tt);
    const pings1 = (d.prepare('SELECT COUNT(*) c FROM ping').get() as { c: number }).c;
    const tasks1 = tt.tasks.length;
    expect(tasks1).toBe(2);

    await fullSync(new FakeGitHub(fixture()), tt);
    const pings2 = (d.prepare('SELECT COUNT(*) c FROM ping').get() as { c: number }).c;
    expect(pings2).toBe(pings1);
    expect(tt.tasks).toHaveLength(tasks1);
  });
});
