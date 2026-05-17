// Row shapes mirror db/migrations/0001_init.ts. Indicative per requirements §14.

export type PingSource = 'notification' | 'search' | 'ci';
export type GithubItemType = 'issue' | 'pr';
/** ping.type: a GitHub item, or a CI-failure ping spawned from a verdict. */
export type PingType = GithubItemType | 'ci';
export type PingState = 'open' | 'handled';
export type HandledVia = 'ticktick' | 'reply' | 'manual';
export type CiState = 'pending' | 'concluded';
export type CiVerdictValue = 'real' | 'noise' | 'na';

export interface PingRow {
  id: number;
  source: PingSource;
  github_thread_key: string;
  readable_ref: string;
  repo: string;
  type: PingType;
  reason: string;
  title: string;
  url: string;
  first_seen_at: string;
  last_activity_at: string;
  state: PingState;
  handled_via: HandledVia | null;
  handled_at: string | null;
}

export interface TicktickLinkRow {
  ping_id: number;
  ticktick_task_id: string;
  project_id: string;
  last_synced_at: string | null;
}

export interface BranchRow {
  id: number;
  repo: string;
  branch: string;
  head_sha: string;
  has_pr: number; // 0 | 1 (SQLite bool)
  pr_number: number | null;
  ci_state: CiState;
  ci_conclusion: 'success' | 'failure' | null; // set when ci_state='concluded'
  pushed_at: string;
}

export interface CiVerdictRow {
  id: number;
  branch_id: number;
  head_sha: string;
  verdict: CiVerdictValue;
  reasoning: string | null;
  decided_at: string;
}

export interface ResearchDocRow {
  ping_id: number;
  md_path: string;
  public_url: string;
  generated_at: string;
}

export interface SyncStateRow {
  key: string;
  value: string | null;
}
