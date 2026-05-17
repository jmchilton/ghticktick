import type { TickTickHostId } from './types.js';

// Dida365 is the China-region deployment of the same API (research §5).
export function tickTickHosts(host: TickTickHostId): { authBase: string; apiBase: string } {
  return host === 'dida365'
    ? { authBase: 'https://dida365.com', apiBase: 'https://api.dida365.com/open/v1' }
    : { authBase: 'https://ticktick.com', apiBase: 'https://api.ticktick.com/open/v1' };
}

/** Web deep link to a task (dashboard "open ping" → TickTick, requirements §12). */
export function tickTickTaskUrl(host: TickTickHostId, projectId: string, taskId: string): string {
  return `${tickTickHosts(host).authBase}/webapp/#p/${projectId}/tasks/${taskId}`;
}
