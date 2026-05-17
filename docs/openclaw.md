# OpenClaw — Research Report (for `ghticktick`)

> **Disambiguation note:** There is also a long-standing, **unrelated** open-source project called **OpenClaw** (a C++ reimplementation of the *Captain Claw* 1997 platformer game, at `github.com/pjasicek/OpenClaw`). That is **NOT** the project covered here and has no "scheduled tasks" feature. The OpenClaw relevant to `ghticktick` is **`openclaw/openclaw`** — a self-hosted personal AI assistant. All findings below concern that project.

> **Confidence caveat:** This is a post–knowledge-cutoff project (repo created 2025-11-24). Core facts (repo, license, language, homepage) are verified via the GitHub API. Cron/scheduling internals are drawn from the official docs site (`docs.openclaw.ai`) plus the in-repo `docs/automation/`. Some specifics (exact retry config keys, file paths) come from documentation that could be read but not exhaustively cross-checked against source; inference vs. documented fact is flagged throughout.

---

## 1. What OpenClaw is

OpenClaw is an **open-source, self-hosted personal AI assistant** that runs locally on the user's own machine (macOS, Windows, Linux) and is reachable through chat platforms the user already uses (WhatsApp, Telegram, Slack, Discord, Signal, iMessage, and many more). It runs as a persistent **local-first "Gateway"** process that manages sessions, channels, tools, and events, and can act autonomously — clearing inboxes, managing calendars, controlling a browser, running shell commands, and executing scheduled/background work. Tagline: *"Your own personal AI assistant. Any OS. Any Platform. The lobster way. 🦞"*

- **Canonical homepage:** https://openclaw.ai
- **GitHub repo:** https://github.com/openclaw/openclaw
- **Docs site:** https://docs.openclaw.ai (a mirror/alt docs domain `open-claw.bot/docs` also appears in results — treat the `docs.openclaw.ai` + in-repo `docs/` as canonical)

Sources: [github.com/openclaw/openclaw](https://github.com/openclaw/openclaw), [openclaw.ai](https://openclaw.ai/)

---

## 2. Purpose / problem / target users

**Problem solved:** A privacy-conscious, single-user AI assistant that you own and run yourself (no mandatory SaaS for core function), reachable from the messaging apps you already use, capable of *proactive* and *scheduled* autonomous action rather than only request/response chat.

**Target users (per homepage):** individuals wanting personal productivity automation; developers/technical users wanting customizable agents; teams wanting autonomous task execution; non-technical users wanting an accessible assistant. Emphasis on "own your data" (a repo topic tag).

Sources: [openclaw.ai](https://openclaw.ai/), GitHub API metadata.

---

## 3. Architecture & tech stack (high level)

- **Language/stack:** TypeScript / Node.js (Node 24 recommended, 22.16+ supported), **pnpm** workspace monorepo. (GitHub API confirms `language: TypeScript`.)
- **Core component — the Gateway:** a long-running local "control plane" process managing sessions, channels, tools, events. The **cron scheduler runs inside the Gateway process** (not inside the model), so no separate job runner is needed.
- **Multi-agent routing:** inbound channels/accounts can be routed to isolated agents/workspaces with per-agent sessions.
- **Persistence:** JSON files under `~/.openclaw/` for cron job defs/state; SQLite (`registry.sqlite`, with WAL maintenance) for the Task Flow orchestration layer.
- **Tooling model:** first-class built-in tools for browser control, canvas, nodes, cron, sessions, and channel actions; extensible **skills** system; **MCP (Model Context Protocol)** plugin support (e.g., a GitHub MCP server plugin).
- **Multi-model:** supports Claude, GPT, and local models (e.g., Ollama/`openai-completions` on loopback), with fallback chains.

Sources: [github.com/openclaw/openclaw](https://github.com/openclaw/openclaw), [docs.openclaw.ai/automation/cron-jobs](https://docs.openclaw.ai/automation/cron-jobs), [taskflow.md](https://github.com/openclaw/openclaw/blob/main/docs/automation/taskflow.md).

---

## 4. Feature overview

- Multi-channel chat presence (20+ channels: WhatsApp, Telegram, Slack, Discord, Google Chat, Signal, iMessage, IRC, MS Teams, Matrix, Feishu, LINE, Mattermost, etc.) plus native macOS menu-bar/iOS/Android companion apps.
- Persistent memory of user preferences/context.
- Browser control (form filling, web data extraction), file management, shell command execution.
- Extensible **skills** registry (community collections cite thousands of skills).
- **Proactive automation:** scheduled tasks (cron), webhooks, Gmail Pub/Sub event triggers.
- **Task Flow:** durable multi-step workflow orchestration layer (state, revisions, sync).
- Multi-model + fallback; multi-agent routing.
- 50+ integrations including **GitHub**, Gmail, Spotify, Obsidian, Twitter, Hue.

Sources: [openclaw.ai](https://openclaw.ai/), [github.com/openclaw/openclaw](https://github.com/openclaw/openclaw).

---

## 5. DEEP DIVE — Scheduled tasks ("cron jobs")

All in this section is **documented** (from `docs.openclaw.ai/automation/cron-jobs` and in-repo `docs/automation/`) unless marked inference.

### 5.1 Scheduling configuration & syntax

Three schedule types:

| Type | Flag | Meaning |
|------|------|---------|
| One-shot | `--at` | ISO 8601 timestamp **or** relative (e.g. `20m`) |
| Fixed interval | `--every` | Recurring at a fixed interval |
| Cron | `--cron` | Standard **5- or 6-field** cron expression, optional `--tz <IANA tz>` |

- Cron parsing uses the **`croner`** library, following **Vixie cron** semantics.
- **Day-of-month vs day-of-week = OR logic** when both are non-wildcard (e.g. `0 9 15 * 1` fires on the 15th *or* every Monday — ~5–6×/month, not once). This is a documented gotcha; guard the second condition in the prompt if you need AND.
- **Auto-stagger:** recurring top-of-hour expressions are auto-jittered by up to 5 min to spread load; override with `--exact` or `--stagger`.
- Jobs can also be defined declaratively in config as `cron: [{ id, schedule, message }]`.

Example (from docs):
```bash
openclaw cron add \
  --name "Market intelligence brief" \
  --cron "0 7 * * 1-5" \
  --tz "America/New_York" \
  --session session:market-intel \
  --message "..." --model "opus" --thinking high
```

### 5.2 Execution model

Four "session styles" determine where a job runs:

| Style | `--session` | Runs in |
|-------|-------------|---------|
| Main | `main` | Next heartbeat turn of main session (reminders, system events) |
| Isolated | `isolated` | Fresh dedicated `cron:<jobId>` session per run (reports, background work) |
| Current | `current` | Session bound at job-creation time (context-aware recurring) |
| Custom | `session:<id>` | Persistent named session (history-building workflows) |

- "Fresh session" for isolated = new transcript/session ID each run; safe user prefs (thinking mode, model overrides) carry forward, **ambient conversation context does not**.
- All cron executions create background task records. Isolated runs use an internal `cron-nested` lane and clean up browser tabs/processes and bundled MCP runtimes on completion.
- `maxConcurrentRuns` (default `1`) limits concurrent scheduled dispatch; raising it allows parallel isolated runs.
- Disable globally via `cron.enabled: false` or env `OPENCLAW_SKIP_CRON=1`.

### 5.3 Persistence & restart behavior

- Job **definitions:** `~/.openclaw/cron/jobs.json` (also `cron.store` config key). Survives Gateway restarts.
- Runtime **state:** separate `jobs-state.json` (so defs stay git-clean).
- On edit, OpenClaw diffs schedule fields and clears stale `nextRunAtMs`; formatting-only edits keep the pending slot.
- On startup, overdue isolated jobs are **rescheduled** outside the channel-connect window rather than replayed immediately.
- `cron.sessionRetention` (e.g. `"24h"`) and a run log with byte/line caps.

### 5.4 Retries

Documented config (JSON5):
```json5
cron: {
  retry: {
    maxAttempts: 3,
    backoffMs: [60000, 120000, 300000],
    retryOn: ["rate_limit", "overloaded", "network", "server_error"]
  }
}
```
- One-shot jobs retry up to 3×. Recurring jobs use exponential backoff (~30 s → 60 m), reset after the next success.
- Skipped runs use a separate counter and **don't** trigger error backoff.
- Model-switch handoffs bounded at 2 retries; if a local model endpoint is down the run is **skipped with a clear error** rather than hanging.
- Phase-specific watchdogs (e.g. "setup timed out before runner start") surface startup/auth failures fast, independent of the job's `timeoutSeconds`.

### 5.5 Time zones

- `--at` timestamps **without** tz → **UTC**.
- `--cron` **without** `--tz` → **Gateway host timezone**.
- `--tz` accepts IANA names (e.g. `America/New_York`). *Recommendation for `ghticktick`: always set `--tz` explicitly to avoid host-tz ambiguity.*

### 5.6 API / management surface

CLI is the documented management interface (no documented REST CRUD for cron itself — see open questions):
```
openclaw cron add ...        openclaw cron list
openclaw cron get <id>       openclaw cron show <id>
openclaw cron edit <id> ...  openclaw cron run <id> [--wait]
openclaw cron runs --id <id> --limit N
openclaw cron remove <id>
```
Delivery modes per job: `announce` (deliver final text if agent didn't), `webhook` (POST a "finished" event to a URL), `none`. Failure routing via `cron.failureDestination` (global) or `job.delivery.failureDestination` (per-job).

### 5.7 Related layer — Task Flow

For multi-step/branching durable workflows, **Task Flow** sits above plain tasks/cron: SQLite-backed, revision-tracked, conflict-detecting, with **Managed** (Task Flow drives tasks) vs **Mirrored** (observes externally-created tasks, e.g. several cron jobs forming one routine) modes. Steps defined in YAML with `approval`/`condition` fields. CLI: `openclaw tasks flow list|show|cancel`.

Sources: [docs.openclaw.ai/automation/cron-jobs](https://docs.openclaw.ai/automation/cron-jobs), [open-claw.bot/docs/tools/automation/cron-jobs](https://open-claw.bot/docs/tools/automation/cron-jobs/), [taskflow.md](https://github.com/openclaw/openclaw/blob/main/docs/automation/taskflow.md), [ququ123.top OpenClaw automation](https://www.ququ123.top/en/2026/02/openclaw-automation/).

---

## 6. Integration points relevant to GitHub & task managers (high relevance to `ghticktick`)

### GitHub
- Integrates via an **MCP GitHub server plugin** (docs/community cite `openclaw plugins install @anthropic/mcp-github`) authenticated with a **fine-grained PAT** stored in OpenClaw config.
- Capabilities cited: issue triage/labeling, PR summaries/oversize flags/stale-review reminders, **GitHub Actions workflow monitoring** (fetch run logs, identify failing step, summarize, alert).
- **Event detection two ways:** (a) **polling** the GitHub API on an interval (cron-driven, 1–5 min lag, consumes rate limit); (b) **inbound webhooks** — GitHub POSTs to a publicly reachable OpenClaw hook endpoint (no API rate-limit cost).
- ⚠️ *Inference / not verified:* the `@anthropic/mcp-github` plugin namespace appears in third-party blog posts, not confirmed from primary docs. Treat the plugin's exact name/source as **unverified**.

### Webhooks (inbound triggers — directly relevant to a GitHub↔TickTick bridge)
Config:
```json5
hooks: { enabled: true, token: "shared-secret", path: "/hooks" }
```
All requests need `Authorization: Bearer <token>` or `x-openclaw-token`. Endpoints:
- `POST /hooks/wake` — enqueue a system event into the main session
- `POST /hooks/agent` — run an isolated agent turn (`message` required; `name`, `agentId`, `model`, `thinking`, …)
- `POST /hooks/<name>` — custom mapped hooks via `hooks.mappings`

Docs warn to keep hook endpoints behind loopback/tailnet/trusted reverse proxy, use dedicated tokens, restrict `hooks.allowedAgentIds`.

### Outbound webhook from cron
A cron job with delivery mode `webhook` will **POST a "finished" event to a URL** on completion — a natural outbound bridge point.

### Gmail Pub/Sub
`openclaw webhooks gmail setup --account <addr>` wires Gmail inbox triggers via Google Pub/Sub; Gateway auto-runs/renews the watcher when `hooks.enabled` and `hooks.gmail.account` set.

### Task managers / TickTick
- **No direct OpenClaw↔TickTick integration found** in any source. OpenClaw advertises "50+ integrations" but TickTick was not among any documented list retrieved.
- Relevant open feature request: **Issue #9465 "Feature Request: Cron Job Hooks System"** (`github.com/openclaw/openclaw/issues/9465`) — surfaced in search; suggests cron→hook wiring is still evolving. Issue body not deep-read; flag for follow-up.

Sources: [clawtank.dev GitHub guide](https://clawtank.dev/blog/openclaw-github-automation-guide), [docs cron-jobs](https://docs.openclaw.ai/automation/cron-jobs), [ququ123.top](https://www.ququ123.top/en/2026/02/openclaw-automation/), [issue #9465](https://github.com/openclaw/openclaw/issues/9465).

---

## 7. Installation / deployment

- **One-liner npm install** via a bash script (homepage).
- **Source install:** `git clone` + `pnpm` (monorepo).
- **Docker** deployment supported (README).
- Runs on macOS / Linux / Windows; macOS companion app requires macOS 15+.
- Headless/remote deployments need attention to Gateway lifecycle (e.g., `launchd` on headless macOS — a community FAQ specifically covers cron-not-running issues there).

Sources: [openclaw.ai](https://openclaw.ai/), [github.com/openclaw/openclaw](https://github.com/openclaw/openclaw), [sshmac.com headless cron FAQ](https://sshmac.com/en/blog/articles/openclaw-2026-scheduled-tasks-headless-mac-gateway-launchd-faq/openclaw-2026-scheduled-tasks-headless-mac-gateway-launchd-faq.html).

---

## 8. Licensing

**MIT License** (verified via GitHub API: `license.spdx_id = MIT`). Open-source, independent project; homepage explicitly states it is **not affiliated with Anthropic**. No pricing disclosed (self-hosted; user supplies model API keys).

---

## 9. Maturity signals (verified via GitHub API, fetched 2026-05-16)

| Metric | Value |
|--------|-------|
| Repo | `openclaw/openclaw` |
| Stars | **372,430** |
| Forks | 77,173 |
| Open issues | 6,960 |
| Created | 2025-11-24 |
| Last push | 2026-05-16 (same day as research — very active) |
| Language | TypeScript |
| Archived | No |
| Topics | ai, assistant, crustacean, molty, openclaw, own-your-data, personal |

**Caveats / signals:**
- **Young repo, very rapid real adoption:** OpenClaw went viral to millions of users within months of the repo's creation — the large star count reflects genuine popularity. As with any fast-moving young project, treat stars as adoption signal rather than a proxy for API stability: behavior and APIs may still be evolving.
- Active community ecosystem already (awesome-skills, awesome-agents, code-agent forks).
- Much of the cron/integration detail (esp. GitHub MCP plugin name, retry key names) comes from **third-party blogs and the docs site**, which may run ahead of or behind the actual `main` code. For `ghticktick`, **pin a version and verify cron/webhook behavior against the actual installed build** before relying on it.

---

## 10. Open questions / ambiguities

- **No documented REST/HTTP API for managing cron jobs** (CRUD is CLI-only in sources found). Inbound `/hooks/agent` can *trigger* agent turns but isn't a cron-management API. Can `ghticktick` create/edit scheduled jobs programmatically without shelling out to the `openclaw` CLI? Unconfirmed.
- **GitHub MCP plugin identity unverified** — `@anthropic/mcp-github` appears only in third-party posts; confirm exact plugin/source from primary docs.
- **No TickTick integration found** anywhere — bridging would be custom (likely via OpenClaw outbound cron `webhook` delivery + a custom service hitting TickTick's API, and/or TickTick→OpenClaw via inbound `/hooks/<name>`). Unconfirmed whether a TickTick skill exists in the skills registry.
- **Two docs domains** (`docs.openclaw.ai` vs `open-claw.bot/docs`) — which is canonical/current? Assumed `docs.openclaw.ai` + in-repo `docs/`.
- **Retry config exact keys/defaults** (`cron.retry.*`) come from docs; not verified against source.
- **Issue #9465 ("Cron Job Hooks System")** suggests cron→hook plumbing may be incomplete/in-flux — read the issue thread before designing `ghticktick` around cron-triggered webhooks.

---

### Key sources
- https://github.com/openclaw/openclaw · https://openclaw.ai/
- https://docs.openclaw.ai/automation/cron-jobs · https://github.com/openclaw/openclaw/blob/main/docs/automation/taskflow.md
- https://open-claw.bot/docs/tools/automation/cron-jobs/
- https://clawtank.dev/blog/openclaw-github-automation-guide
- https://www.ququ123.top/en/2026/02/openclaw-automation/
- https://github.com/openclaw/openclaw/issues/9465
- https://sshmac.com/en/blog/articles/openclaw-2026-scheduled-tasks-headless-mac-gateway-launchd-faq/openclaw-2026-scheduled-tasks-headless-mac-gateway-launchd-faq.html

**Bottom line for `ghticktick`:** OpenClaw is a real, distinct, very active TypeScript self-hosted AI-assistant project (not the platformer). Its scheduling model is a Gateway-embedded cron (croner/Vixie semantics, JSON-file persistence at `~/.openclaw/cron/jobs.json`, isolated/session execution styles, exponential-backoff retries, per-job webhook delivery). The most relevant bridge primitives for a GitHub↔TickTick connector are **inbound `/hooks/*` (bearer-token webhooks)** and **outbound cron `webhook` delivery** — but there's no native TickTick integration and no documented programmatic cron-management API, so plan for CLI invocation or custom glue.
