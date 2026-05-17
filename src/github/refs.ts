import type { GithubItemType } from '../domain/types.js';

export interface ThreadRef {
  owner: string;
  repo: string;
  repoFullName: string;
  number: number;
  type: GithubItemType;
}

const RE = /\/repos\/([^/]+)\/([^/]+)\/(issues|pulls)\/(\d+)/;

/** Parse a notification subject API URL into a thread ref. */
export function parseSubjectApiUrl(url: string): ThreadRef | undefined {
  const m = RE.exec(url);
  if (!m) return undefined;
  const [, owner, repo, kind, num] = m;
  if (!owner || !repo || !num) return undefined;
  return {
    owner,
    repo,
    repoFullName: `${owner}/${repo}`,
    number: Number(num),
    type: kind === 'pulls' ? 'pr' : 'issue',
  };
}

export function refKey(r: { repoFullName: string; number: number; type: GithubItemType }): string {
  return `${r.repoFullName}#${r.number}:${r.type}`;
}
