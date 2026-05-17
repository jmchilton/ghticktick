import type {
  BranchState,
  GitHubClient,
  NotificationItem,
  NotificationsResult,
  PushEvent,
  SearchItem,
  ThreadDetail,
} from '../../src/github/types.js';
import type { CiAggregate } from '../../src/github/ci-aggregate.js';
import type { Visibility } from '../../src/github/public-filter.js';

export interface FakeConfig {
  viewer: string;
  notifications: Omit<NotificationsResult, 'items'> & { items: NotificationItem[] };
  /** Subsequent listNotifications calls return these in order (e.g. a later 304). */
  notificationsSequence?: NotificationsResult[];
  search: SearchItem[];
  /** key = `owner/repo#number:type` */
  threads: Record<string, ThreadDetail>;
  repoVisibility?: Record<string, Visibility | 'gone'>;
  pushEvents?: PushEvent[];
  /** key = `repo/full#branch` */
  branchStates?: Record<string, BranchState>;
  /** key = `repo/full@sha` */
  ciAggregates?: Record<string, CiAggregate>;
}

export class FakeGitHub implements GitHubClient {
  private notifCall = 0;
  readonly threadFetches: string[] = [];

  constructor(private cfg: FakeConfig) {}

  async getViewerLogin(): Promise<string> {
    return this.cfg.viewer;
  }

  async listNotifications(): Promise<NotificationsResult> {
    const seq = this.cfg.notificationsSequence;
    if (seq && this.notifCall < seq.length) return seq[this.notifCall++]!;
    return { ...this.cfg.notifications };
  }

  async searchIssues(): Promise<SearchItem[]> {
    return this.cfg.search;
  }

  async getThread(ref: {
    owner: string;
    repo: string;
    number: number;
    type: 'issue' | 'pr';
  }): Promise<ThreadDetail> {
    const key = `${ref.owner}/${ref.repo}#${ref.number}:${ref.type}`;
    this.threadFetches.push(key);
    const t = this.cfg.threads[key];
    if (!t) throw new Error(`FakeGitHub: no thread fixture for ${key}`);
    return t;
  }

  async getRepoVisibility(fullName: string): Promise<Visibility | 'gone'> {
    const v = this.cfg.repoVisibility?.[fullName];
    if (v) return v;
    // Default: infer from any thread fixture for that repo; else public.
    for (const t of Object.values(this.cfg.threads)) {
      if (t.repoFullName === fullName) return { private: t.repoPrivate };
    }
    return { private: false };
  }

  async listMyPushEvents(): Promise<PushEvent[]> {
    return this.cfg.pushEvents ?? [];
  }

  async getBranchState(repoFullName: string, branch: string): Promise<BranchState> {
    return (
      this.cfg.branchStates?.[`${repoFullName}#${branch}`] ?? {
        exists: true,
        merged: false,
        hasOpenPr: false,
        prNumber: null,
      }
    );
  }

  async getCiAggregate(repoFullName: string, headSha: string): Promise<CiAggregate> {
    return (
      this.cfg.ciAggregates?.[`${repoFullName}@${headSha}`] ?? {
        total: 0,
        allConcluded: false,
        failed: false,
      }
    );
  }
}
