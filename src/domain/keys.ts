import type { GithubItemType } from './types.js';

// Dedup spine (plan §4.1, decision Q3): the issue/PR GraphQL node_id is the
// canonical github_thread_key; readable_ref is the human-facing alias.

export function buildThreadKey(nodeId: string): string {
  const key = nodeId.trim();
  if (!key) throw new Error('buildThreadKey: nodeId must be non-empty');
  return key;
}

export function buildReadableRef(p: {
  owner: string;
  repo: string;
  number: number;
  type: GithubItemType;
}): string {
  const owner = p.owner.trim();
  const repo = p.repo.trim();
  if (!owner || !repo) throw new Error('buildReadableRef: owner/repo must be non-empty');
  if (!Number.isInteger(p.number) || p.number <= 0) {
    throw new Error('buildReadableRef: number must be a positive integer');
  }
  return `${owner}/${repo}#${p.number}:${p.type}`;
}

// CI-spawned pings (plan §4.3) use a synthetic, deterministic thread key.
export function buildCiThreadKey(repo: string, headSha: string): string {
  const r = repo.trim();
  const s = headSha.trim();
  if (!r || !s) throw new Error('buildCiThreadKey: repo/headSha must be non-empty');
  return `ci:${r}@${s}`;
}
