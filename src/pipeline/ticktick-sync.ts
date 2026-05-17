import type { DB } from '../db/db.js';
import type { TickTickClient, TickTickTask } from '../ticktick/types.js';
import { resolveProjectId } from '../ticktick/project.js';
import { buildTaskTitle, buildTaskBody } from '../ticktick/task-format.js';
import {
  listOpenPings,
  getTicktickLink,
  getPingIdByTaskId,
  getResearchDoc,
  upsertTicktickLink,
  markHandled,
} from '../db/repo.js';
import type { PingRow } from '../domain/types.js';

const STATUS_COMPLETED = 2;

export interface TickTickSyncSummary {
  projectId: string;
  completionsDetected: number;
  created: number;
  updated: number;
  reopened: number;
}

export interface TickTickSyncOptions {
  db: DB;
  client: TickTickClient;
  cfg: { ticktickProjectName: string; resolvedTicktickProjectId: string | null };
  now: Date;
  persistProjectId: (id: string) => Promise<void>;
}

/**
 * A completed task resolves its ping only when the completion is at least as
 * recent as the last thread activity. An older completion means the ping was
 * reopened by newer activity → it must NOT re-resolve (it gets reopened below).
 * Missing completedTime → treat as a genuine resolution (conservative).
 */
function completionResolves(task: TickTickTask, ping: PingRow): boolean {
  if (task.status !== STATUS_COMPLETED) return false;
  if (!task.completedTime) return true;
  return task.completedTime >= ping.last_activity_at;
}

export async function syncTickTick(opts: TickTickSyncOptions): Promise<TickTickSyncSummary> {
  const { db, client, now } = opts;
  const projectId = await resolveProjectId(client, opts.cfg, opts.persistProjectId);
  const summary: TickTickSyncSummary = {
    projectId,
    completionsDetected: 0,
    created: 0,
    updated: 0,
    reopened: 0,
  };

  const tasks = await client.getProjectTasks(projectId);
  const byId = new Map<string, TickTickTask>();
  for (const t of tasks) byId.set(t.id, t);

  // 1) TickTick → handled: a completed task resolves its still-open ping.
  for (const t of tasks) {
    if (t.status !== STATUS_COMPLETED) continue;
    const pingId = getPingIdByTaskId(db, t.id);
    if (pingId === undefined) continue;
    const ping = db.prepare('SELECT * FROM ping WHERE id = ?').get(pingId) as PingRow | undefined;
    if (!ping || ping.state !== 'open') continue;
    if (completionResolves(t, ping)) {
      if (markHandled(db, pingId, 'ticktick', now.toISOString())) summary.completionsDetected++;
    }
  }

  // 2) Open pings → ensure an open, current task exists.
  const nowIso = now.toISOString();
  for (const ping of listOpenPings(db)) {
    const title = buildTaskTitle({ title: ping.title, repo: ping.repo });
    // Always include the research link if enriched, so any body rewrite stays
    // consistent with `ghtt enrich` (single-source body, plan §3).
    const content = buildTaskBody({
      url: ping.url,
      readableRef: ping.readable_ref,
      researchUrl: getResearchDoc(db, ping.id)?.public_url,
    });
    const link = getTicktickLink(db, ping.id);

    if (!link) {
      const t = await client.createTask({ projectId, title, content });
      upsertTicktickLink(db, ping.id, t.id, projectId, nowIso);
      summary.created++;
      continue;
    }

    const task = byId.get(link.ticktick_task_id);
    if (!task) {
      // Mapping points at a vanished task → recreate.
      const t = await client.createTask({ projectId, title, content });
      upsertTicktickLink(db, ping.id, t.id, projectId, nowIso);
      summary.created++;
      continue;
    }

    if (task.status === STATUS_COMPLETED) {
      // Open ping but completed task (and completion did NOT resolve it above)
      // → reopened by a new mention; reactivate the task.
      await client.updateTask({ taskId: task.id, projectId, title, content, status: 0 });
      upsertTicktickLink(db, ping.id, task.id, projectId, nowIso);
      summary.reopened++;
      continue;
    }

    // Open task exists: only rewrite when the thread changed since last sync.
    if (!link.last_synced_at || ping.last_activity_at > link.last_synced_at) {
      await client.updateTask({ taskId: task.id, projectId, title, content, status: 0 });
      upsertTicktickLink(db, ping.id, task.id, projectId, nowIso);
      summary.updated++;
    }
  }

  return summary;
}
