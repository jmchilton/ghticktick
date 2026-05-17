import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { DB } from '../db/db.js';
import type { TickTickHostId } from '../ticktick/types.js';
import { tickTickTaskUrl } from '../ticktick/hosts.js';
import {
  listOpenPings,
  listBranches,
  listResolvedPingsSince,
  listResearchDocs,
  getTicktickLink,
  getResearchDoc,
  getCiVerdict,
  getPingById,
} from '../db/repo.js';
import { renderMarkdown } from './markdown.js';
import { dashboardPage, researchPage, type DashboardView } from './templates.js';

export interface RenderSiteOptions {
  docRoot: string;
  publicBaseUrl: string;
  ticktickHost: TickTickHostId;
  resolvedTicktickProjectId: string | null;
  now: Date;
  resolvedWindowDays?: number;
}

export interface RenderSiteResult {
  pagesWritten: number;
}

function buildDashboard(db: DB, opts: RenderSiteOptions): DashboardView {
  const windowDays = opts.resolvedWindowDays ?? 14;
  const sinceIso = new Date(opts.now.getTime() - windowDays * 86_400_000).toISOString();

  const openPings = listOpenPings(db).map((p) => {
    const link = getTicktickLink(db, p.id);
    const research = getResearchDoc(db, p.id);
    return {
      title: p.title,
      repo: p.repo,
      url: p.url,
      readableRef: p.readable_ref,
      ticktickUrl: link
        ? tickTickTaskUrl(opts.ticktickHost, link.project_id, link.ticktick_task_id)
        : undefined,
      researchUrl: research?.public_url,
    };
  });

  const branches = listBranches(db).map((b) => {
    const v = getCiVerdict(db, b.id, b.head_sha);
    return {
      repo: b.repo,
      branch: b.branch,
      headSha: b.head_sha,
      hasPr: b.has_pr === 1,
      prNumber: b.pr_number,
      ciState: b.ci_state,
      ciConclusion: b.ci_conclusion,
      verdict: v ? { value: v.verdict, reasoning: v.reasoning } : undefined,
    };
  });

  const resolved = listResolvedPingsSince(db, sinceIso).map((p) => ({
    title: p.title,
    repo: p.repo,
    url: p.url,
    handledVia: p.handled_via ?? 'unknown',
    handledAt: p.handled_at ?? '',
    researchUrl: getResearchDoc(db, p.id)?.public_url,
  }));

  return { generatedAt: opts.now.toISOString(), openPings, branches, resolved };
}

async function renderResearchPages(db: DB, intoDir: string): Promise<number> {
  const docs = listResearchDocs(db);
  if (docs.length === 0) return 0;
  const dir = path.join(intoDir, 'research');
  await fs.mkdir(dir, { recursive: true });
  let n = 0;
  for (const doc of docs) {
    let md: string;
    try {
      md = await fs.readFile(doc.md_path, 'utf8');
    } catch {
      continue; // canonical md missing → skip rather than emit a broken page
    }
    const ping = getPingById(db, doc.ping_id);
    const fileName = path.basename(new URL(doc.public_url).pathname);
    await fs.writeFile(
      path.join(dir, fileName),
      researchPage(ping?.title ?? 'Research', renderMarkdown(md)),
    );
    n++;
  }
  return n;
}

/**
 * Full regenerate to a sibling temp dir, then a two-rename swap into the
 * doc-root (plan §4.2 step 7) so nginx never serves a half-written or stale
 * site. The only data source is SQLite, which §1 guarantees is public-only.
 */
export async function renderSite(db: DB, opts: RenderSiteOptions): Promise<RenderSiteResult> {
  const docRoot = path.resolve(opts.docRoot);
  const parent = path.dirname(docRoot);
  await fs.mkdir(parent, { recursive: true });

  const stamp = `${process.pid}.${Date.now()}`;
  const tmpDir = path.join(parent, `.ghtt-site.${stamp}`);
  const oldDir = `${docRoot}.old.${stamp}`;
  await fs.mkdir(tmpDir, { recursive: true });

  try {
    await fs.writeFile(path.join(tmpDir, 'index.html'), dashboardPage(buildDashboard(db, opts)));
    const research = await renderResearchPages(db, tmpDir);

    const hadOld = await fs
      .stat(docRoot)
      .then(() => true)
      .catch(() => false);
    if (hadOld) await fs.rename(docRoot, oldDir);
    await fs.rename(tmpDir, docRoot);
    if (hadOld) await fs.rm(oldDir, { recursive: true, force: true });

    return { pagesWritten: 1 + research };
  } catch (err) {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    throw err;
  }
}
