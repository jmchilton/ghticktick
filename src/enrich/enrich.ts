import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { DB } from '../db/db.js';
import type { TickTickClient } from '../ticktick/types.js';
import { researchDir, ensureResearchDir } from '../config/paths.js';
import { researchMdName, researchPublicUrl } from '../site/research-paths.js';
import { getPingById, getTicktickLink, upsertResearchDoc, upsertTicktickLink } from '../db/repo.js';
import { buildTaskTitle, buildTaskBody } from '../ticktick/task-format.js';

export interface EnrichOptions {
  db: DB;
  pingId: number;
  markdown: string; // research content (authored by OpenClaw; ghtt has no LLM)
  publicBaseUrl: string;
  ticktick?: TickTickClient | undefined;
  now: Date;
}

export interface EnrichResult {
  mdPath: string;
  publicUrl: string;
  relinked: boolean;
}

/**
 * Persist a research doc for one ping (plan §3 / requirements §11): canonical
 * markdown on disk, path+public-URL in SQLite, and the TickTick task body
 * relinked. Deterministic and idempotent on ping_id — re-running overwrites
 * the canonical doc. ghtt never authors the content (no LLM, §4).
 */
export async function enrichPing(opts: EnrichOptions): Promise<EnrichResult> {
  const { db, pingId, now } = opts;
  const ping = getPingById(db, pingId);
  if (!ping) throw new Error(`enrich: no ping with id ${pingId}`);

  await ensureResearchDir();
  const threadKey = ping.github_thread_key;
  const mdPath = path.join(researchDir(), researchMdName(threadKey));
  await fs.writeFile(mdPath, opts.markdown);

  const publicUrl = researchPublicUrl(opts.publicBaseUrl, threadKey);
  const nowIso = now.toISOString();
  upsertResearchDoc(db, ping.id, mdPath, publicUrl, nowIso);

  let relinked = false;
  const link = getTicktickLink(db, ping.id);
  if (opts.ticktick && link) {
    await opts.ticktick.updateTask({
      taskId: link.ticktick_task_id,
      projectId: link.project_id,
      title: buildTaskTitle({ title: ping.title, repo: ping.repo }),
      content: buildTaskBody({
        url: ping.url,
        readableRef: ping.readable_ref,
        researchUrl: publicUrl,
      }),
      status: 0,
    });
    upsertTicktickLink(db, ping.id, link.ticktick_task_id, link.project_id, nowIso);
    relinked = true;
  }

  return { mdPath, publicUrl, relinked };
}
