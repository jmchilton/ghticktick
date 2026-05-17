import type { TickTickClient } from './types.js';

/**
 * Resolve the dedicated project id: cached → as-is; else find by configured
 * name; else auto-create. `persist` caches the resolved id (config).
 */
export async function resolveProjectId(
  client: TickTickClient,
  cfg: { ticktickProjectName: string; resolvedTicktickProjectId: string | null },
  persist: (projectId: string) => Promise<void>,
): Promise<string> {
  if (cfg.resolvedTicktickProjectId) return cfg.resolvedTicktickProjectId;

  const projects = await client.listProjects();
  const found = projects.find((p) => p.name === cfg.ticktickProjectName);
  const proj = found ?? (await client.createProject(cfg.ticktickProjectName));
  await persist(proj.id);
  return proj.id;
}
