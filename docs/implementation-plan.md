# ghticktick — Implementation Plan

Derived from `docs/requirements.md` (interview-final, no open MVP requirement questions) + background research (`ticktick-api.md`, `openclaw.md`). This is the implementation/sequencing doc requirements §intro defers to.

Status: **MVP complete. Phases 0–5 implemented (red-to-green, 103 tests green).** Decisions §8 (Q1–Q16). Consistent with `requirements.md` incl. the §1 *Accepted limitation* (no divergence).

---

## 1. Guiding constraints (from requirements)

- **§1 PUBLIC DATA ONLY** is the dominant design force. One chokepoint filter; every ingestion path routes through it before _any_ persistence. Adversarial tests mandatory.
- Deterministic core owns all data integrity. **No LLM in `ghtt`.** OpenClaw never writes SQLite/TickTick directly — only via `ghtt` subcommands (single-writer invariant).
- Everything keyed on `github_thread_key`; all upserts idempotent on it. `sync` run twice = no-op delta.
- TickTick Open API is minimal (per-project CRUD only, no list-all, no refresh guarantee) — design around it, not against it.

---

## 2. Stack & tooling (recommended calls)

| Concern       | Choice                                      | Rationale                                                                                                                                                  |
| ------------- | ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Language      | TypeScript / Node                           | Required (§decisions 1).                                                                                                                                   |
| Pkg manager   | **pnpm**                                    | Decided. Matches OpenClaw VPS toolchain.                                                                                                                   |
| Runtime/build | `tsc` → `dist/`, `bin/ghtt` shim            | Decided. No runtime TS dep; robust for cron-invoked CLI.                                                                                                   |
| SQLite        | **`better-sqlite3`**                        | Decided. Synchronous, mature. Native build validated in Phase 0 (no `node:sqlite` fallback).                                                               |
| GitHub        | **Octokit** (`octokit` + throttling plugin) | Conditional requests (ETag/304), pagination, rate-limit headers, types — exactly the notifications/search/checks surface needed. Auth via `gh auth token`. |
| TickTick      | hand-rolled `fetch` client                  | API is ~10 endpoints; no good TS lib (research §3). Full control of throttle + body/Basic auth fallback.                                                   |
| Markdown→HTML | `markdown-it`                               | Research-doc rendering; safe defaults.                                                                                                                     |
| Static site   | hand-rolled template fns                    | No framework justified for a few pages.                                                                                                                    |
| Tests         | **vitest**                                  | TS-native, fast, good mocking; fixture-driven.                                                                                                             |
| Lint/format   | eslint + prettier                           | Standard.                                                                                                                                                  |

No LLM SDK in `ghtt` by design.

---

## 3. Module layout

```
src/
  cli.ts                  arg dispatch → commands
  commands/
    sync.ts  enrich.ts  resolve.ts  ci-verdict.ts  auth-ticktick.ts  doctor.ts  pending.ts
  config/
    config.ts             load/merge ~/.config/ghtt/config + defaults
    paths.ts              XDG paths; enforce dir 0700 / secret 0600
  domain/
    types.ts              Ping, Branch, CiVerdict, ResearchDoc …
    keys.ts               github_thread_key derivation (single source of truth)
  db/
    db.ts                 better-sqlite3 open + migrate
    migrations/0001_init.sql
    repo.ts               typed query helpers (upsert idempotent on thread key)
  github/
    client.ts             Octokit factory from `gh auth token`
    public-filter.ts      THE boundary: repo.private===true → drop (+ visibility re-check)
    notifications.ts      GET /notifications: since=, ETag/304, X-Poll-Interval
    search.ts             mentions:@me reconcile (windowed)
    threads.ts            fetch thread once → pin mention + detect my reply
    events.ts             /users/{me}/events/public → PushEvents (14d)
    checks.ts             check-runs + commit statuses aggregate for head SHA
  ticktick/
    auth.ts               OAuth2 auth-code, local 127.0.0.1 listener
    client.ts             Open API CRUD; host set; throttle; body→Basic fallback
    project.ts            resolve dedicated project, auto-create, cache id
  pipeline/
    ingest-pings.ts       notifications+search → filtered ping upserts/reopen
    resolve-detect.ts     my-reply OR ticktick-complete → handled
    branch-track.ts       events→branch rows; CI step-1 aggregation; pre-PR end
    upsert-ticktick.ts    idempotent task create/update/reopen/complete
    spawn-ci-ping.ts      real verdict → synthetic ping (idempotent)
  site/
    render.ts             full regenerate; atomic publish to doc-root
    templates/*.ts
  enrich/
    enrich.ts             write canonical md; store path+url; relink TT body + dashboard
  log.ts
test/
  fixtures/github/*.json  public+private notifications, search, thread(+my reply),
                          push events, check-runs (pending/concluded/failure)
  fixtures/ticktick/*.json
  *.test.ts
```

**Testability seams:** `GitHubClient` and `TickTickClient` are interfaces; prod = real impl, tests = fixture/mock impl. `ghtt` has no LLM seam to mock — the CI verdict enters via the `ci-verdict` _command_ (OpenClaw is the LLM, external); tests call the command/function with canned verdicts (satisfies requirements §15 "verdict logic tested with canned classifications").

---

## 4. Key algorithms

### 4.1 `github_thread_key` (dedup spine) — DECIDED: issue/PR `node_id`

Key = the issue/PR GraphQL **`node_id`**, with human-readable `owner/repo#number:type` stored alongside for the dashboard. Resolution path (no _extra dedicated_ call): search-reconcile items carry `node_id` directly on the REST search result; notification items expose only `subject.url` (a REST API URL) — `node_id` is read from the thread fetch we already do for mention-pin + reply-detect (§4.2 step 2). Implication to test: a thread seen via search-only (no notification) must still be fetched to obtain `node_id` for keying. CI-spawned pings use synthetic key `ci:<repo>@<head_sha>`.

### 4.2 `ghtt sync` (deterministic, idempotent, ordered)

1. **Preflight** (shared with `doctor`): `gh auth token` present; `GET /notifications` 200 — on 403 fail fast with exact `gh auth refresh -s notifications` message (no silent degradation, §6); TickTick token present + expiry check (warn if near 6-mo); load config; migrate DB.
2. **Ingest pings**
   - Notifications: `since=`+ETag from `sync_state`; honor 304 (skip) and `X-Poll-Interval`; first-ever run seeds 7d. **MVP pipeline: `reason=mention` only** (Q9). `review_requested`/`assign` are persisted to the `reason` column when seen but do **not** flow the pipeline — model accommodates them, MVP doesn't ship them (requirements §3).
   - Search reconcile every run, windowed `updated:>=<last_run>` (first run 7d) — bounds historic blowup, stays under 30/min. MVP query: `mentions:@me` (design-goal-later: `review-requested:@me`, `assignee:@me`).
   - **Public filter every item before any write.** Fetch each thread **once**, reuse for (a) pin the real mention, (b) detect my reply.
   - Upsert `ping` on thread key. New mention on a `handled` ping → **reopen** (state=open, clear handled\_\*).
3. **Branch tracking**
   - `/users/{me}/events/public` PushEvents ≤14d → `(repo, branch, head_sha, pushed_at)`. No defensive public re-filter — rely on the feed's public-only guarantee (accepted limitation, requirements §6); flip/deletion still caught by the §4.2-step-6 purge.
   - Detect PR for branch → `has_pr`/`pr_number`.
   - **CI step-1:** aggregate all check-runs + commit statuses for `head_sha`; all finished (any conclusion) → `ci_state=concluded` + aggregate result. Mixed/pending → stay pending.
   - Pre-PR end: PR opened → PR-tracked; merged/deleted → drop; aged out 14d → silently drop (no nudge, §9).
4. **Resolution detect** (open pings only): my comment/review dated after ping → `handled(reply)` (no triviality filter); TickTick dedicated-project task completed → `handled(ticktick)`. GitHub-read alone never resolves.
5. **TickTick upsert**: resolve/auto-create project (cache id); per open ping create-if-absent / update-if-present from `ticktick_link`; reopen completed task on new mention; throttle (serialize + small delay; limits undocumented). `real` CI verdict rows → `spawn-ci-ping` → same task pipeline. `noise` → recorded, no task.
6. **Visibility re-check / purge** (DECIDED Q4, AMENDED): for repos of currently-tracked items, if a repo is now `private` (flipped after earlier ingest) or `gone` (404) → purge ping/branch/research rows and exclude from site. The already-created **TickTick task is intentionally NOT deleted** — accepted limitation per requirements §1 (residual exposure confined to the user's private TickTick; public dashboard stays safe because site/SQLite purge runs). Ingestion-time private-drop remains mandatory + adversarially tested; the SQLite/site flip-purge is tested; TickTick-task deletion is deferred, not implemented.
7. **Site render**: full regenerate to a temp dir, then atomic move into doc-root (`/var/www/github.jmchilton.net/`, dashboard `/`, research `/research/`) so nginx never serves a half-written page.
8. **Persist `sync_state`** (since, ETag, events cursor, last_run).
9. **Emit JSON summary** on stdout: new pings (enrich candidates) + concluded-failure branches needing a verdict — consumed by the OpenClaw agent turn (see §5). `ghtt pending --json` gives the same idempotently on demand.

Idempotency contract: every external write is "create if absent else update," keyed on thread key. Two consecutive `sync`s over identical fixtures → zero new pings/tasks. Enforced by tests.

### 4.3 CI verdict path (closes the requirements gap — DECIDED Q1)

Requirements §9/§14 require OpenClaw to submit a real-vs-noise verdict, but §5's command list named none. Plan adds **`ghtt ci-verdict <branch-id> --real|--noise --reason <text>`** (extends §5) (writes `ci_verdict`; OpenClaw stays non-writer; single-writer invariant preserved). On the _next_ `sync`, a `real` row spawns a ping idempotently on `ci:<repo>@<head_sha>`; `noise` renders muted with reasoning, no task.

### 4.4 TickTick auth (`ghtt auth ticktick`)

Auth-code: spin a one-shot `http://127.0.0.1:<port>/callback` listener; open consent URL; capture `code`; exchange at `/oauth/token` trying **POST-body creds first, HTTP-Basic on 400** (research §1.2 ambiguity). Persist `access_token`+`expires_in`+obtained-at to `~/.config/ghtt/` 0600. No assumed refresh — `sync` warns as ~6-mo expiry nears; re-run consent. Host set (TickTick/Dida365) configurable.

---

## 5. OpenClaw integration (config + glue, minimal `ghtt` code)

- Cron is CLI-only, set up **once**, documented (not `ghtt` code):
  `openclaw cron add --name "ghtt sync" --cron "0 */3 * * *" --tz America/Chicago --session isolated --message "<agent prompt>"`
- Agent prompt template (shipped in `docs/`): "run `ghtt sync`; parse its JSON; for each enrich candidate apply your own heuristic (long/multi-participant/real ask) and if warranted `ghtt enrich <id>`; for each concluded-failure branch judge real vs noise and `ghtt ci-verdict <branch> …`." Enrichment gating is OpenClaw's judgement, no config rule list (§10).
- nginx server block + doc-root provisioning is deployment, **out of `ghtt` scope** (Q10) — `ghtt` only writes files into the configured doc-root.

---

## 6. Phased sequencing (red-to-green per behavior)

Each phase: write failing tests first, implement to green, run new tests, full suite (small repo) before commit. Phase 1 is the data-integrity priority.

Progress: Phases 0–3 ✅ · Phase 4 ✅ · Phase 5 ✅ — MVP complete (103 tests).

- **Phase 0 ✅ — Scaffold.** pnpm/TS/vitest/eslint; `bin/ghtt`; config+paths w/ 0700/0600; DB open+migrate; domain types; `github_thread_key`; `ghtt doctor` skeleton + GitHub-scope probe. Tests: config defaults, perms, migrate, doctor 200/403.
- **Phase 1 ✅ — GitHub ingest + public filter + pings (no TickTick/site).** Octokit-from-`gh`; notifications (ETag/304/since/7d-seed); search reconcile (`mentions:@me`, windowed); thread fetch (mention pin + reply detect + `node_id` keying incl. search-only items); **public-filter chokepoint**; ping upsert/reopen for `reason=mention` (schema/`reason` column accommodates `review_requested`/`assign` but no pipeline — Q9); resolve-by-reply; visibility-flip purge. Tests: adversarial private-drop (notifications + flip→purge SQLite/site; events path not defensively filtered by decision — requirements §6), idempotency (2× sync, reopen, reply-resolve), search-only-item keying.
- **Phase 2 ✅ — TickTick.** `ghtt auth ticktick` (listener, body/Basic fallback, expiry warn); client (host set, throttle); project resolve/auto-create; idempotent task upsert/reopen; completion poll → `handled(ticktick)`. Tests: mocked client, idempotency, project auto-create, reopen.
- **Phase 3 ✅ — Branches + CI step-1 + verdict intake.** events→branches; PR detection; check/status aggregation; pre-PR end conditions; `ghtt ci-verdict`; real→spawn-ping (idempotent), noise→muted. Tests: aggregation states (pending/concluded/failure), verdict→ping idempotency, noise no-task.
- **Phase 4 ✅ — Static site + research + enrich.** Built in two slices. _Slice 1:_ `site/` renderer — `markdown-it` (`html:false`), `research-paths` (slug/URL single source), escaped hand-rolled templates, **two-rename atomic publish**; dashboard sections open / branch+CI (incl. muted-noise reasoning) / recently-resolved (window = `resolvedWindowDays`, default 14). _Slice 2:_ `ghtt enrich <id>` — markdown via **stdin** (no LLM in ghtt; OpenClaw pipes content), canonical md + `research_doc` upsert + TT body relink, idempotent on ping_id; re-renders site; wired `renderSite` into `sync` (non-fatal). Integration fix: `ticktick-sync` now always rebuilds the body with the stored research URL (else a later sync clobbers enrich's relink). Tests: 3-section render, md→html safety, HTML-injection escaping, **atomic stale-file replacement**, enrich idempotency, relink-survives-sync.
- **Phase 5 ✅ — OpenClaw wiring + glue.** Shared `buildPending` worklist (enrich candidates = open pings w/o research doc; verdict candidates = concluded-failure branches w/o verdict) folded into `sync --json` and re-queryable via `ghtt pending [--json]`; `ghtt resolve <id>` (manual handled, SQLite-only); full `doctor` (+ TickTick token/expiry, research-dir 0700, doc-root writability — warns, never fails, on pre-deploy absences); `docs/openclaw-runbook.md` (cron one-liner, agent-prompt template specifying **enrich-markdown-on-stdin**, nginx block, doc-root provisioning) + `README.md`; end-to-end fixture test (ingest→branch→TickTick→site→pending, privacy + idempotency). Full suite green.

---

## 7. Risks / watch-items (post-decision)

- **better-sqlite3 native build** must compile on the VPS — hard gate in Phase 0 (no fallback chosen; failure means revisiting Q7).
- **node_id keying for search-only items**: items found only via search reconcile (never notified) still need a thread fetch to obtain `node_id`. Verify cost is acceptable at 3h cadence; covered by a dedicated Phase-1 test.
- **TickTick token-endpoint auth method** unconfirmed (body vs Basic) — implement both, decide empirically at first real `auth ticktick`.
- **Repo visibility flip / deletion**: SQLite + site purge is mandatory + tested. TickTick-task deletion is a *known, accepted gap* (requirements §1 *Accepted limitation*) — the orphaned task lingers in the user's private TickTick. Watch-item: revisit (add `deleteTask` + orphan reconciliation) if in-scope repos may realistically flip/transfer.
- **TickTick task deep-link URL** (`{authBase}/webapp/#p/{projectId}/tasks/{taskId}`, `ticktick/hosts.ts`) is best-effort — not in the API docs/research. Verify empirically at first real use (same class of watch-item as the auth method).
- OpenClaw cron/hooks plumbing is young (research §10) — pin a version, verify cron behavior on the actual installed build before relying on it.

---

## 8. Resolved decisions

| #   | Decision                                                                                                                               |
| --- | -------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| Q1  | \*\*New `ghtt ci-verdict <branch> --real                                                                                               | --noise --reason`\*\* command (extends §5). |
| Q2  | **`sync --json` + `ghtt pending --json`** — emit on sync, idempotent re-query on demand.                                               |
| Q3  | Dedup key = issue/PR **`node_id`** (`owner/repo#num:type` stored alongside). _Chosen over the draft's repo#num rec._                   |
| Q4  | Visibility flip/gone → purge SQLite+site+research. TickTick-task deletion **deferred (accepted limitation, requirements §1)** — not implemented.   |
| Q5  | Search window = **`updated:>=last_run`**, first run 7d.                                                                                |
| Q6  | **pnpm**.                                                                                                                              |
| Q7  | **better-sqlite3** (native build hard-gated in Phase 0; no `node:sqlite` fallback).                                                    |
| Q8  | **`tsc` → `dist/` + `bin/ghtt`**.                                                                                                      |
| Q9  | **`reason` column only, no MVP pipeline** for `review_requested`/`assign` — matches requirements §3 (model accommodates; not shipped). |
| Q10 | nginx server block + doc-root provisioning **out of `ghtt` scope** (deployment/runbook doc).                                           |
| Q11 | **Mention-pinning implemented** (plan §4.2): client now fetches comment/body text; resolve-by-reply pins the latest non-viewer `@me` mention, falls back to last-word when none is detectable. (Closed the prior reply-detect gap.) |
| Q12 | **`ghtt enrich` reads research markdown from stdin** (ghtt has no LLM; OpenClaw pipes content). Phase-5 agent-prompt template must say so. |
| Q13 | **`ticktick-sync` always rebuilds the task body with the stored research URL** — single-source body so a later sync never clobbers an enrich relink. |
| Q14 | **Site render is non-fatal in `sync`/`enrich`** — logged warning, not an abort; SQLite is source of truth, next sync regenerates. `enrich` re-renders the full site so the dashboard relink is immediate. |
| Q15 | **"Recently resolved" window = `resolvedWindowDays`, default 14**, reusing the push-lookback span — **intentionally not a separate config field** (decided). |
| Q16 | **Research `.md` written with default perms** inside the 0700 research dir — it is public content, not a secret; the dir already protects it locally (decided; no 0600). |

Plan is consistent with `requirements.md` (incl. §1 *Accepted limitation*); no divergence, no open questions.
