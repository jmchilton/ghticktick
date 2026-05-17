import type { GithubItemType } from '../domain/types.js';
import type { Visibility } from './public-filter.js';
import type { CiAggregate } from './ci-aggregate.js';

// Normalized GitHub shapes the pipeline consumes (decoupled from Octokit).

export interface NotificationItem {
  threadId: string; // notification thread id
  reason: string; // 'mention' | 'review_requested' | 'assign' | ...
  repoFullName: string; // owner/repo
  repoPrivate: boolean; // notification.repository.private (early, non-authoritative)
  subjectType: 'Issue' | 'PullRequest' | string;
  subjectApiUrl: string; // API url of the issue/PR
  updatedAt: string; // ISO
}

export interface NotificationsResult {
  status: 200 | 304;
  etag: string | undefined;
  pollIntervalSec: number | undefined;
  items: NotificationItem[];
}

export interface SearchItem {
  repoFullName: string;
  number: number;
  type: GithubItemType;
  apiUrl: string;
  updatedAt: string;
}

export interface ThreadComment {
  author: string; // login
  createdAt: string; // ISO
  body?: string; // comment/review text; used to pin the real @mention (plan §4.2)
}

export interface ThreadDetail {
  nodeId: string; // issue/PR GraphQL node id → github_thread_key
  owner: string;
  repo: string;
  number: number;
  type: GithubItemType;
  title: string;
  htmlUrl: string;
  repoFullName: string;
  repoPrivate: boolean; // AUTHORITATIVE visibility
  // Opening issue/PR description — itself a possible @mention site (plan §4.2).
  body?: string;
  author?: string | undefined; // opener login (may be absent: deleted user)
  createdAt?: string; // ISO — issue/PR creation
  comments: ThreadComment[]; // issue comments + PR review (comments/reviews), normalized
}

export interface PushEvent {
  repoFullName: string;
  branch: string;
  headSha: string;
  pushedAt: string; // ISO
}

export interface BranchState {
  exists: boolean;
  merged: boolean; // an associated PR was merged
  hasOpenPr: boolean;
  prNumber: number | null;
}

export interface GitHubClient {
  getViewerLogin(): Promise<string>;
  listNotifications(opts: { since?: string; etag?: string }): Promise<NotificationsResult>;
  searchIssues(query: string): Promise<SearchItem[]>;
  getThread(ref: {
    owner: string;
    repo: string;
    number: number;
    type: GithubItemType;
  }): Promise<ThreadDetail>;
  /** Visibility re-check for the flip→purge path. 'gone' on 404. */
  getRepoVisibility(fullName: string): Promise<Visibility | 'gone'>;
  /** My recent PushEvents (public events feed is inherently public-only, §6). */
  listMyPushEvents(): Promise<PushEvent[]>;
  getBranchState(repoFullName: string, branch: string): Promise<BranchState>;
  getCiAggregate(repoFullName: string, headSha: string): Promise<CiAggregate>;
}
