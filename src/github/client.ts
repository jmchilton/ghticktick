import { Octokit } from 'octokit';
import type {
  BranchState,
  GitHubClient,
  NotificationItem,
  NotificationsResult,
  PushEvent,
  SearchItem,
  ThreadComment,
  ThreadDetail,
} from './types.js';
import type { Visibility } from './public-filter.js';
import { aggregateCi, type CiAggregate } from './ci-aggregate.js';

// Thin adapter: Octokit ↔ the normalized shapes the pipeline consumes.
// Integration-validated via live `ghtt sync`/`doctor`; the pipeline itself is
// unit-tested against the fake (plan §15).
export function makeOctokitClient(token: string): GitHubClient {
  const octokit = new Octokit({ auth: token, userAgent: 'ghticktick' });

  return {
    async getViewerLogin(): Promise<string> {
      const { data } = await octokit.rest.users.getAuthenticated();
      return data.login;
    },

    async listNotifications(opts): Promise<NotificationsResult> {
      try {
        const res = await octokit.request('GET /notifications', {
          all: false,
          per_page: 50,
          ...(opts.since ? { since: opts.since } : {}),
          headers: opts.etag ? { 'if-none-match': opts.etag } : {},
        });
        const poll = res.headers['x-poll-interval'];
        const items: NotificationItem[] = res.data.map((n) => ({
          threadId: n.id,
          reason: n.reason,
          repoFullName: n.repository.full_name,
          repoPrivate: n.repository.private,
          subjectType: n.subject.type,
          subjectApiUrl: n.subject.url ?? '',
          updatedAt: n.updated_at,
        }));
        return {
          status: 200,
          etag: typeof res.headers.etag === 'string' ? res.headers.etag : undefined,
          pollIntervalSec: poll ? Number(poll) : undefined,
          items,
        };
      } catch (err) {
        if (isStatus(err, 304)) {
          return { status: 304, etag: opts.etag, pollIntervalSec: undefined, items: [] };
        }
        throw err;
      }
    },

    async searchIssues(query): Promise<SearchItem[]> {
      const items = await octokit.paginate(octokit.rest.search.issuesAndPullRequests, {
        q: query,
        per_page: 100,
        advanced_search: 'true',
      });
      const out: SearchItem[] = [];
      for (const it of items) {
        const ref = parseRepoUrl(it.repository_url);
        if (!ref) continue;
        out.push({
          repoFullName: ref,
          number: it.number,
          type: it.pull_request ? 'pr' : 'issue',
          apiUrl: it.url,
          updatedAt: it.updated_at,
        });
      }
      return out;
    },

    async getThread(ref): Promise<ThreadDetail> {
      const { owner, repo, number, type } = ref;
      const [issue, repository] = await Promise.all([
        octokit.rest.issues.get({ owner, repo, issue_number: number }),
        octokit.rest.repos.get({ owner, repo }),
      ]);

      const comments: ThreadComment[] = [];
      for (const c of await octokit.paginate(octokit.rest.issues.listComments, {
        owner,
        repo,
        issue_number: number,
        per_page: 100,
      })) {
        if (c.user?.login)
          comments.push({
            author: c.user.login,
            createdAt: c.created_at,
            body: c.body ?? '',
          });
      }
      if (type === 'pr') {
        for (const r of await octokit.paginate(octokit.rest.pulls.listReviews, {
          owner,
          repo,
          pull_number: number,
          per_page: 100,
        })) {
          if (r.user?.login && r.submitted_at) {
            comments.push({
              author: r.user.login,
              createdAt: r.submitted_at,
              body: r.body ?? '',
            });
          }
        }
      }

      return {
        nodeId: issue.data.node_id,
        owner,
        repo,
        number,
        type,
        title: issue.data.title,
        htmlUrl: issue.data.html_url,
        repoFullName: repository.data.full_name,
        repoPrivate: repository.data.private,
        body: issue.data.body ?? '',
        author: issue.data.user?.login,
        createdAt: issue.data.created_at,
        comments,
      };
    },

    async getRepoVisibility(fullName): Promise<Visibility | 'gone'> {
      const [owner, repo] = fullName.split('/');
      if (!owner || !repo) return 'gone';
      try {
        const { data } = await octokit.rest.repos.get({ owner, repo });
        return { private: data.private };
      } catch (err) {
        if (isStatus(err, 404)) return 'gone';
        throw err;
      }
    },

    async listMyPushEvents(): Promise<PushEvent[]> {
      const { data: me } = await octokit.rest.users.getAuthenticated();
      const events = await octokit.paginate('GET /users/{username}/events/public', {
        username: me.login,
        per_page: 100,
      });
      const out: PushEvent[] = [];
      for (const e of events) {
        if (e.type !== 'PushEvent' || !e.repo?.name || !e.created_at) continue;
        const payload = e.payload as {
          ref?: string;
          head?: string;
          commits?: { sha: string }[];
        };
        if (!payload.ref?.startsWith('refs/heads/')) continue;
        const headSha = payload.head ?? payload.commits?.at(-1)?.sha;
        if (!headSha) continue;
        out.push({
          repoFullName: e.repo.name,
          branch: payload.ref.slice('refs/heads/'.length),
          headSha,
          pushedAt: e.created_at,
        });
      }
      return out;
    },

    async getBranchState(repoFullName, branch): Promise<BranchState> {
      const [owner, repo] = repoFullName.split('/');
      if (!owner || !repo)
        return { exists: false, merged: false, hasOpenPr: false, prNumber: null };

      let exists = true;
      try {
        await octokit.rest.repos.getBranch({ owner, repo, branch });
      } catch (err) {
        if (isStatus(err, 404)) exists = false;
        else throw err;
      }

      const prs = await octokit.rest.pulls.list({
        owner,
        repo,
        head: `${owner}:${branch}`,
        state: 'all',
        per_page: 100,
      });
      const open = prs.data.find((p) => p.state === 'open');
      const merged = prs.data.some((p) => p.merged_at != null);
      return {
        exists,
        merged,
        hasOpenPr: !!open,
        prNumber: open?.number ?? prs.data[0]?.number ?? null,
      };
    },

    async getCiAggregate(repoFullName, headSha): Promise<CiAggregate> {
      const [owner, repo] = repoFullName.split('/');
      if (!owner || !repo) return { total: 0, allConcluded: false, failed: false };

      const checkRuns = await octokit.paginate(octokit.rest.checks.listForRef, {
        owner,
        repo,
        ref: headSha,
        per_page: 100,
      });
      const combined = await octokit.rest.repos.getCombinedStatusForRef({
        owner,
        repo,
        ref: headSha,
      });
      const statusCount = combined.data.total_count;
      const statusState =
        statusCount === 0
          ? ('none' as const)
          : (combined.data.state as 'success' | 'failure' | 'pending');

      return aggregateCi({
        checkRuns: checkRuns.map((c) => ({ status: c.status, conclusion: c.conclusion })),
        statusState,
        statusCount,
      });
    },
  };
}

function isStatus(err: unknown, status: number): boolean {
  return typeof err === 'object' && err !== null && (err as { status?: number }).status === status;
}

function parseRepoUrl(repositoryUrl: string): string | undefined {
  const m = /\/repos\/([^/]+)\/([^/]+)$/.exec(repositoryUrl);
  return m ? `${m[1]}/${m[2]}` : undefined;
}
