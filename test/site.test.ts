import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb, migrate, type DB } from '../src/db/db.js';
import {
  upsertPing,
  markHandled,
  upsertTicktickLink,
  upsertResearchDoc,
  upsertBranch,
  setBranchCi,
  recordCiVerdict,
  getBranch,
} from '../src/db/repo.js';
import { renderMarkdown } from '../src/site/markdown.js';
import { researchSlug, researchPublicUrl } from '../src/site/research-paths.js';
import { renderSite } from '../src/site/render.js';

const NOW = new Date('2026-05-17T12:00:00Z');

function db(): DB {
  const d = openDb(':memory:');
  migrate(d);
  return d;
}

function addPing(d: DB, over: { key: string; repo: string; title: string; url: string }): number {
  return upsertPing(d, {
    source: 'notification',
    githubThreadKey: over.key,
    readableRef: `${over.repo}#1:issue`,
    repo: over.repo,
    type: 'issue',
    reason: 'mention',
    title: over.title,
    url: over.url,
    activityAt: '2026-05-17T10:00:00Z',
    seenAt: '2026-05-17T10:00:00Z',
  }).id;
}

describe('markdown → html', () => {
  it('renders basic markdown and does NOT pass through raw HTML (safe default)', () => {
    const html = renderMarkdown('# Title\n\nHello **world** <script>alert(1)</script>');
    expect(html).toContain('<h1>Title</h1>');
    expect(html).toContain('<strong>world</strong>');
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
  });
});

describe('research-paths', () => {
  it('slugifies node ids and synthetic CI keys to filename-safe tokens', () => {
    expect(researchSlug('I_kwDOABcd-12_34')).toBe('I_kwDOABcd-12_34');
    expect(researchSlug('ci:owner/repo@deadbeef')).toBe('ci-owner-repo-deadbeef');
  });
  it('builds the public URL under /research/ regardless of trailing slash', () => {
    expect(researchPublicUrl('https://github.jmchilton.net', 'ci:o/r@abc')).toBe(
      'https://github.jmchilton.net/research/ci-o-r-abc.html',
    );
    expect(researchPublicUrl('https://github.jmchilton.net/', 'NODE1')).toBe(
      'https://github.jmchilton.net/research/NODE1.html',
    );
  });
});

describe('site render', () => {
  let docRoot: string;
  let tmp: string;

  beforeEach(async () => {
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ghtt-site-'));
    docRoot = path.join(tmp, 'www');
  });
  afterEach(async () => {
    await fs.rm(tmp, { recursive: true, force: true });
  });

  const opts = () => ({
    docRoot,
    publicBaseUrl: 'https://github.jmchilton.net',
    ticktickHost: 'ticktick' as const,
    resolvedTicktickProjectId: 'proj1',
    now: NOW,
    resolvedWindowDays: 14,
  });

  it('renders dashboard sections: open pings, branch/CI incl. muted noise, recently resolved', async () => {
    const d = db();
    const openId = addPing(d, {
      key: 'NODE_open',
      repo: 'octo/pub',
      title: 'Need your input',
      url: 'https://github.com/octo/pub/issues/1',
    });
    upsertTicktickLink(d, openId, 'TASK1', 'proj1', NOW.toISOString());

    const resId = addPing(d, {
      key: 'NODE_done',
      repo: 'octo/pub',
      title: 'Already answered',
      url: 'https://github.com/octo/pub/issues/2',
    });
    markHandled(d, resId, 'reply', '2026-05-16T09:00:00Z');

    const bId = upsertBranch(d, {
      repo: 'octo/pub',
      branch: 'feat/x',
      headSha: 'abc123',
      pushedAt: '2026-05-17T08:00:00Z',
    });
    setBranchCi(d, bId, 'concluded', 'failure');
    recordCiVerdict(d, bId, 'abc123', 'noise', 'flaky network test', NOW.toISOString());

    const r = await renderSite(d, opts());
    expect(r.pagesWritten).toBeGreaterThanOrEqual(1);

    const html = await fs.readFile(path.join(docRoot, 'index.html'), 'utf8');
    expect(html).toContain('Need your input');
    expect(html).toContain('https://github.com/octo/pub/issues/1');
    expect(html).toContain('TASK1'); // TickTick deep link present
    expect(html).toContain('Already answered'); // recently resolved section
    expect(html).toContain('feat/x');
    expect(html).toContain('flaky network test'); // muted-noise reasoning shown
  });

  it('renders a research page from canonical md and links it from the dashboard', async () => {
    const d = db();
    const pid = addPing(d, {
      key: 'NODE_open',
      repo: 'octo/pub',
      title: 'Deep question',
      url: 'https://github.com/octo/pub/issues/3',
    });
    const mdPath = path.join(tmp, 'NODE_open.md');
    await fs.writeFile(mdPath, '# Research\n\nKey **finding** here.');
    const url = researchPublicUrl('https://github.jmchilton.net', 'NODE_open');
    upsertResearchDoc(d, pid, mdPath, url, NOW.toISOString());

    await renderSite(d, opts());

    const research = await fs.readFile(path.join(docRoot, 'research', 'NODE_open.html'), 'utf8');
    expect(research).toContain('<h1>Research</h1>');
    expect(research).toContain('<strong>finding</strong>');

    const dash = await fs.readFile(path.join(docRoot, 'index.html'), 'utf8');
    expect(dash).toContain(url); // dashboard links the research doc
  });

  it('atomic publish replaces the previous site wholesale (no stale files)', async () => {
    const d = db();
    addPing(d, {
      key: 'NODE_open',
      repo: 'octo/pub',
      title: 'First render only',
      url: 'https://github.com/octo/pub/issues/4',
    });
    await renderSite(d, opts());
    // Drop a stale file into the live docRoot; a republish must remove it.
    await fs.writeFile(path.join(docRoot, 'STALE.html'), 'old');
    expect(
      await fs
        .stat(path.join(docRoot, 'STALE.html'))
        .then(() => true)
        .catch(() => false),
    ).toBe(true);

    await renderSite(d, opts());
    expect(
      await fs
        .stat(path.join(docRoot, 'STALE.html'))
        .then(() => true)
        .catch(() => false),
    ).toBe(false);
    // And the dashboard is still valid after the swap.
    const html = await fs.readFile(path.join(docRoot, 'index.html'), 'utf8');
    expect(html).toContain('First render only');
  });

  it('escapes HTML in titles (no injection from GitHub-sourced text)', async () => {
    const d = db();
    addPing(d, {
      key: 'NODE_x',
      repo: 'octo/pub',
      title: '<img src=x onerror=alert(1)>',
      url: 'https://github.com/octo/pub/issues/5',
    });
    await renderSite(d, opts());
    const html = await fs.readFile(path.join(docRoot, 'index.html'), 'utf8');
    expect(html).not.toContain('<img src=x onerror=alert(1)>');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
  });

  // keep getBranch import meaningful for future assertions
  it('branch row helper is available', () => {
    const d = db();
    const id = upsertBranch(d, {
      repo: 'o/r',
      branch: 'b',
      headSha: 's',
      pushedAt: NOW.toISOString(),
    });
    expect(getBranch(d, id)?.branch).toBe('b');
  });
});
