import { tickTickHosts } from './hosts.js';
import type { TickTickClient, TickTickProject, TickTickTask, TickTickToken } from './types.js';

// Rate limits are undocumented (research §1.6) → serialize requests with a
// minimum spacing. Conservative; fine at the ≥3h sync cadence.
const MIN_INTERVAL_MS = 300;

function normalizeIso(s: string | null | undefined): string | null {
  if (!s) return null;
  const t = Date.parse(s);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
}

interface RawTask {
  id: string;
  projectId: string;
  title?: string;
  status?: number;
  completedTime?: string | null;
}

export function makeTickTickClient(token: TickTickToken): TickTickClient {
  const { apiBase } = tickTickHosts(token.host);
  let chain: Promise<unknown> = Promise.resolve();

  function schedule<T>(fn: () => Promise<T>): Promise<T> {
    const run = chain.then(fn, fn);
    chain = run.then(
      () => new Promise((r) => setTimeout(r, MIN_INTERVAL_MS)),
      () => new Promise((r) => setTimeout(r, MIN_INTERVAL_MS)),
    );
    return run as Promise<T>;
  }

  async function req<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await fetch(`${apiBase}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token.accessToken}`,
        'content-type': 'application/json',
        accept: 'application/json',
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`TickTick ${method} ${path} → ${res.status}: ${text}`);
    }
    const text = await res.text();
    return (text ? JSON.parse(text) : {}) as T;
  }

  const mapTask = (t: RawTask): TickTickTask => ({
    id: t.id,
    projectId: t.projectId,
    title: t.title ?? '',
    status: t.status ?? 0,
    completedTime: normalizeIso(t.completedTime),
  });

  return {
    listProjects: () =>
      schedule(() => req<TickTickProject[]>('GET', '/project')).then((ps) =>
        ps.map((p) => ({ id: p.id, name: p.name })),
      ),

    createProject: (name) =>
      schedule(() => req<TickTickProject>('POST', '/project', { name })).then((p) => ({
        id: p.id,
        name: p.name,
      })),

    getProjectTasks: (projectId) =>
      schedule(() =>
        req<{ tasks?: RawTask[] }>('GET', `/project/${encodeURIComponent(projectId)}/data`),
      ).then((d) => (d.tasks ?? []).map(mapTask)),

    createTask: (input) =>
      schedule(() =>
        req<RawTask>('POST', '/task', {
          projectId: input.projectId,
          title: input.title,
          content: input.content,
        }),
      ).then(mapTask),

    updateTask: (input) =>
      schedule(() =>
        req<RawTask>('POST', `/task/${encodeURIComponent(input.taskId)}`, {
          id: input.taskId,
          projectId: input.projectId,
          title: input.title,
          content: input.content,
          status: input.status,
        }),
      ).then(mapTask),
  };
}
