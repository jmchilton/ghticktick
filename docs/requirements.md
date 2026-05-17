# ghticktick — Requirements

Personal GitHub-triage system: routinely turn the GitHub things that need your attention into TickTick tasks + a dashboard, with OpenClaw scheduling the runs and selectively attaching research docs.

Status: requirements (interview-derived). Not a plan; implementation/sequencing tracked separately.

---

## 1. Core invariant — PUBLIC DATA ONLY

**The system ingests only public-repo data. Private-repo notifications, branches, and thread content are filtered out at the ingestion boundary and MUST never reach SQLite, TickTick, research docs, or the dashboard.**

This is the privacy/security model that makes a publicly-hosted static dashboard safe. It is a hard constraint, not a feature toggle. Every ingestion path applies the public filter before anything is persisted.

**Accepted limitation — post-ingest visibility flip / repo deletion.** If a repo is *public when first ingested* (so a TickTick task was already created) and *later* flips private, or is deleted/transferred (404 → treated `gone`), `ghtt` purges the SQLite rows and excludes it from the dashboard, but does **not** delete the already-created TickTick task. The task (thread title + GitHub URL of the now-private/gone repo) lingers in the user's private TickTick account. Accepted because: (a) such flips/deletions are not anticipated for in-scope repos; (b) the public dashboard — the asset §1 exists to protect — stays safe regardless, since the SQLite/site purge still runs; (c) residual exposure is confined to the single user's own private TickTick, not anything public. Ingestion-time filtering is unaffected: anything from a repo that is private *at ingest* is still never persisted anywhere. Closing this (adding `deleteTask` + orphan reconciliation) is deferred, not designed-out — revisit if in-scope repos may realistically flip.

---

## 2. Goals

- Any GitHub "ping" to me on a **public** repo becomes a TODO: a TickTick task to respond + a SQLite record + a dashboard entry.
- Track **public** branches I pushed recently toward CI-green, including pre-PR branches.
- OpenClaw schedules the deterministic sync and **selectively** writes research documents for priority/complex pings.
- A regenerated static dashboard I can glance at.

## 3. Scope

**MVP**
- `@`-mention pings (public repos) → TickTick task + DB + dashboard.
- Branch tracking (public): branches I pushed recently, PR'd **and** pre-PR, toward green.
- Two-step CI: deterministic "all checks concluded" → OpenClaw real-vs-noise verdict.
- Selective OpenClaw research docs.
- Static dashboard regenerated each sync.

**Design goals (build the model to accommodate; not shipped in MVP)**
- `review_requested` and `assigned` pings (same pipeline, different `reason`).

**Non-goals / explicitly out**
- Any private-repo data, ever (one scoped exception: a TickTick task created while a repo was public is not deleted if the repo later flips private/gone — see §1 *Accepted limitation*).
- Multi-user / auth / multi-tenant.
- GitActionBoard as a runtime dependency (design reference only).
- Mutating GitHub notification read-state.
- Bidirectional TickTick sync beyond reading task-completion.
- Dashboard as a write/action surface (read-only).

---

## 4. Architecture

```
                 OpenClaw (VPS, always-on)
                 ├─ cron (>= every 3h) ──► invokes `ghtt sync`  (deterministic, NO LLM)
                 └─ agent turn ──────────► `ghtt enrich <id>`   (selective research doc)
                                  │
        ┌─────────────────────────┴─────────────────────────────┐
        │            Deterministic core (TypeScript/Node)        │
        │  GitHub ingest → public filter → SQLite ── TickTick     │
        │                              └────────────► static site │
        └────────────────────────────────────────────────────────┘
                                  │
                 SQLite (~/.config/ghtt/ghtt.db)
                                  │
            nginx on jmchilton.net ──► github.jmchilton.net (placeholder)
            static HTML dashboard + rendered research docs (public-repo data only)
```

- **Deterministic core**: a TS/Node CLI. No LLM in the data-integrity path. Owns GitHub polling, the public filter, SQLite, TickTick CRUD, static-site regeneration.
- **OpenClaw**: (a) cron trigger that shells `ghtt sync` no more often than every 3 hours; (b) agent turns that run enrichment for selected pings only. OpenClaw never owns data integrity.
- **SQLite**: single source of truth for "handled" state and dedup.
- **Host**: VPS `jmchilton.net` (always-on), OpenClaw Gateway local to it, nginx serving the static site.

## 5. Components & responsibilities

| Component | Responsibility |
|---|---|
| `ghtt sync` | Poll GitHub, apply public filter, upsert pings/branches in SQLite, idempotently upsert TickTick tasks, detect resolutions, regenerate static site. Deterministic, idempotent, no LLM. |
| `ghtt enrich <id>` | (Invoked by OpenClaw agent) produce a markdown research doc for one ping; record path + public URL in SQLite; relink TickTick task body. |
| `ghtt resolve <id>` | Manual force-close escape hatch. |
| `ghtt auth ticktick` | One-time OAuth2 consent flow (local listener) → store long-lived token. |
| `ghtt doctor` | Setup/health check incl. GitHub-scope probe. |
| static site renderer | Part of `sync`; writes HTML dashboard + rendered research docs into the nginx-served directory. |

## 6. GitHub ingestion

- **Auth**: reuse `gh auth token`. The VPS runtime already has a working `gh` login (OpenClaw uses `gh` on that machine), carrying the `repo` scope that `GET /notifications` accepts. No PAT fallback. `ghtt doctor` (and `sync` startup) still probes `/notifications` and fails fast on 403 instructing `gh auth refresh -s notifications` — no silent degradation.
- **Pings — primary**: `GET /notifications` (incremental `since=`, honor `X-Poll-Interval`, ETag/304). Carries `reason` (`mention` MVP; `review_requested`/`assign` design goals). Read-only — we never PATCH notifications read-state; "seen" lives in our SQLite.
- **Pings — reconcile**: Search API (`mentions:@me`, later `review-requested:@me` / `assignee:@me`) runs **every sync** as backfill for items subscription quirks drop (cheap at the ≥3h cadence, well under the 30 req/min search limit).
- **Public filter**: drop any notification/issue/PR/branch where the owning repo is private (`repository.private === true`) before persistence. Notifications thread-level → core fetches the thread to (a) pin the actual mention and (b) detect my reply (same fetch reused).
- **Branches**: seed from my **public** events — `GET /users/{me}/events/public` PushEvents → `(repo, branch)` pushed within the **last 14 days** (configurable). The public events feed is inherently public-only, so the branch path relies on that API guarantee and does **not** re-apply the public filter defensively (accepted: the upstream guarantee is the boundary here; flip/deletion of a branch repo is still caught by the §1 *Accepted limitation* purge path).
- **First-run seed**: notifications cursor seeds from the **last 7 days** on first ever run, then strictly incremental via `since`/ETag.

## 7. Ping lifecycle

- **Identity**: one task **per thread (issue/PR)**. Repeated mentions in the same thread bump/re-surface the same task; if it was completed and a new mention arrives, **re-open** it. No duplicate tasks per conversation.
- **Resolution → "handled" in SQLite** when **either**:
  1. the linked TickTick task is completed (core polls the dedicated TickTick project), or
  2. **any** comment or review **authored by me** on that thread is dated after the ping (no triviality filter — a brief reply still resolves it).
- GitHub-notification-read alone does **not** resolve (too lossy). Manual `ghtt resolve <id>` always available.
- Dashboard is read-only; it never sets state.

## 8. TickTick integration

- **Official Open API**, OAuth2 authorization-code, one-time human consent via `ghtt auth ticktick` (local redirect listener). Long-lived (~6mo) token; no reliable refresh → core warns when nearing expiry and re-runs consent. Token in `~/.config/ghtt/` (0600).
- **Dedicated Project** (not Inbox; Open API can't read Inbox). `ghtt` **auto-creates the project if absent**; project **name configurable** in config (default `GitHub`); resolved project id cached in config/DB.
- **Idempotent upsert**: SQLite stores the ping↔TickTick-task mapping (stable GitHub thread key → TickTick task id). Create if absent, update if present, re-open on new mention. Never rely on listing all tasks (API can't).
- Task body: title = thread title + repo; body includes deep links to the GitHub thread and (if enriched) the public research-doc URL.
- Host set (TickTick vs Dida365) configurable. Throttle writes (rate limits undocumented).

## 9. Branch tracking

- Tracked branches = public branches from recent PushEvents; **PR'd and pre-PR** both tracked.
- **Step 1 (deterministic)**: core watches checks/statuses for the branch head SHA; transitions branch to `checks_concluded` when all check-runs + commit statuses for that SHA have finished (any conclusion).
- **Step 2 (OpenClaw agent verdict)** on a concluded **failure**: classify real failure vs noise/flaky/infra.
  - **Real** → becomes a ping/TODO (TickTick task + DB + dashboard), same lifecycle as §7.
  - **Noise** → recorded and shown **muted** on the dashboard with OpenClaw's reasoning; **no task**.
- Pre-PR branch tracking ends when: a PR opens (transitions to PR-tracked), the branch is merged or deleted, or it ages out of the 14-day push lookback. **No stale-pre-PR nudge** — aged-out pre-PR branches are silently dropped.

## 10. OpenClaw integration

- **Scheduling**: an OpenClaw cron job invokes the `ghtt sync` shell command **every 3 hours**. The scheduled run is the *deterministic CLI*, not an agent turn. (At 3h cadence, Notifications `X-Poll-Interval` and GitHub rate limits are non-issues.)
- **Enrichment (selective)**: enrichment is gated by **OpenClaw's own heuristic judgement** per ping (e.g. long/multi-participant thread, looks like a real ask) — no config rule list. Flagged pings get a research doc via an agent turn calling `ghtt enrich <id>`; the rest get a plain TODO, no research, no token spend.
- OpenClaw owns no SQLite/TickTick writes directly — it goes through `ghtt` commands so the deterministic core stays the single writer.
- Cron management is CLI-only on OpenClaw; the schedule is created once via `openclaw cron add`.

## 11. Research documents

- Canonical markdown per item under `~/.config/ghtt/research/<thread-key>.md`.
- Rendered to HTML into the nginx-served site directory during `sync`.
- SQLite stores both the local path and the public URL.
- Linked from the TickTick task body **and** the dashboard entry.

## 12. Dashboard

- Static HTML, fully regenerated every `sync`, written to the nginx doc-root `/var/www/github.jmchilton.net/` (dashboard at `/`, rendered research at `/research/`); served at **`github.jmchilton.net`**.
- Read-only. Sections: open pings (with TickTick + GitHub deep links + research link), branch/CI status (incl. muted-noise items with reasoning), recently resolved.
- **Public hosting is safe only because of §1**: only public-repo data ever enters the HTML/research files. No nginx auth needed.

## 13. Config & secrets

- `~/.config/ghtt/` (dir 0700, secret files 0600):
  - tokens: TickTick OAuth token (GitHub token reused from `gh`, not stored).
  - `config` (with defaults): TickTick project name (`GitHub`), TickTick host set (TickTick), site doc-root (`/var/www/github.jmchilton.net/`), public base URL (`https://github.jmchilton.net`), push lookback (14d), notifications first-run seed (7d), cron note (every 3h), resolved TickTick project id (cached).
  - `ghtt.db` (SQLite), `research/` (canonical markdown).

## 14. Data model (SQLite, indicative)

- `ping`(id, source[notification|search], github_thread_key UNIQUE, repo, type[issue|pr], reason, title, url, first_seen_at, last_activity_at, state[open|handled], handled_via[ticktick|reply|manual], handled_at)
- `ticktick_link`(ping_id, ticktick_task_id, project_id, last_synced_at)
- `branch`(id, repo, branch, head_sha, has_pr, pr_number, ci_state[pending|concluded], pushed_at)
- `ci_verdict`(branch_id, head_sha, verdict[real|noise|na], reasoning, decided_at) → `real` may spawn a `ping`
- `research_doc`(ping_id, md_path, public_url, generated_at)
- `sync_state`(key, value) — notifications `since`/ETag cursors, events cursor, last run.

Dedup key everywhere = `github_thread_key` (stable GitHub node/thread id). All upserts idempotent on it.

## 15. Testing strategy (red-to-green)

- Deterministic core is the priority: unit + integration tests with **recorded GitHub fixtures** (public + private samples → assert private dropped at the boundary) and a **mocked TickTick** client. Red-to-green per behavior.
- Idempotency tests: same sync run twice → no duplicate pings/TickTick tasks; new mention re-opens; resolution closes.
- Public-filter tests are mandatory and adversarial (private repo in notifications, private branch in events → assert never persisted/rendered).
- OpenClaw-facing parts (`enrich`, triage verdict) behind an interface so the deterministic pipeline is testable without an LLM; verdict logic tested with canned classifications.
- Run new tests before claiming done; full relevant suite before commit.

---

## Resolved decisions (interview)

1. Stack: **TypeScript/Node**.
2. Dashboard: **`github.jmchilton.net`**, doc-root `/var/www/github.jmchilton.net/` (dashboard `/`, research `/research/`).
3. GitHub auth: **`gh auth token`** — VPS already has a working `gh` login (OpenClaw uses it); no PAT fallback.
4. TickTick project: **auto-create if absent**, name configurable (default `GitHub`).
5. Reply detection: **any** comment/review I author after the ping resolves it (no triviality filter).
6. Pre-PR end: drop on **PR-open / merge / delete / 14d age-out**; **no** stale nudge.
7. Lookback: **pushes 14d**, **notifications first-run 7d** (then incremental).
8. Enrichment gate: **OpenClaw heuristic judgement** per ping; no config rule list.
9. Search reconcile: **every sync**.
10. Cron: **every 3 hours**.

No open questions remaining for MVP requirements.
