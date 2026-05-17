# GitActionBoard — Research Report

Background research for **ghticktick** (bridging GitHub Actions status → TickTick).

## Summary

**GitactionBoard** (styled "Gitaction Board") is an open-source, self-hosted **dashboard and build monitor for GitHub Actions**. It solves the problem of tracking CI/CD health across *many* repositories at once: instead of opening each repo's Actions tab, teams point GitactionBoard at a set of repos and get a single wall-board view of workflow run status (red/green), plus optional security monitoring (secret-scan and code-scan alerts) and reliability/performance metrics. It is built and maintained by **OTTO** (the German e-commerce company) as an open-source project, and it deliberately speaks the **CCTray** protocol so existing build-radiator/notification tooling can consume GitHub Actions status. Sources: [repo README](https://github.com/otto-de/gitactionboard), [Medium intro by maintainer](https://medium.com/@suman.maity112/gitaction-board-the-ultimate-dashboard-for-github-action-2863ab7d9f16).

## Identity

| Field | Value |
|---|---|
| Canonical repo | **https://github.com/otto-de/gitactionboard** |
| Owner / org | `otto-de` (OTTO, open-source org) |
| Docs | In-repo `README.md` + `USAGE.md` + `CHANGELOG.md` (no separate docs site) |
| Live demo | https://otto-de.github.io/gitactionboard/ (mock data; auth disabled) |
| Docker image | `ottoopensource/gitactionboard` ([Docker Hub](https://hub.docker.com/r/ottoopensource/gitactionboard)) |
| License | **Apache-2.0** |

Note the naming nuance: repo/package slug is **`gitactionboard`** (one word, lowercase); branding writes it "Gitaction Board" / "GitactionBoard". The prompt's "GitActionBoard" maps to this project. (Documented — confirmed via search + README.)

## Maturity / activity signals

- **~154 GitHub stars** (as observed May 2026).
- Active release cadence: latest **v5.1.0 — 2025-12-13**; **v5.0.0 — 2025-02-10** (major: SQLite cache + metrics dashboard); v4.1.x through 2024. Multi-year, regularly maintained.
- Languages (GitHub bar): **Java 74%**, JavaScript 13%, Vue 10.8%, Shell 1.9%.
- Multi-architecture container images since v4.1.0.

Source: [repo page](https://github.com/otto-de/gitactionboard), [CHANGELOG.md](https://github.com/otto-de/gitactionboard/blob/main/CHANGELOG.md).

## Feature overview (documented)

- Monitor **workflow run status** across multiple public and private repositories in one board.
- Monitor **GitHub secret-scanning alerts** and **code-scanning / code-standard-violation alerts** across repos (opt-in).
- **Hide healthy builds**; show/hide specific workflow jobs from the UI.
- **Filter** workflow runs by **branch name** and by **triggering event type** (v5.1.0 era).
- **Key metrics** for workflow reliability/performance (metrics dashboard introduced in v5.0.0, backed by SQLite time-series storage).
- **MS Teams notifications** on failures (v5.0.0+).
- **Dark / light themes** with persisted preference (v2.0.0+).
- **CCTray XML + JSON** export of build status (see API below).
- GitHub API **response caching** to stay under rate limits.

A dedicated "screensaver / TV mode" is **not explicitly documented** as a named feature — the product is itself a full-screen wall-board, and CCTray output lets external radiator tools handle TV display. (Inference; flagged.)

## Architecture & tech stack

- **Backend:** Java (74% of repo). Strongly indicative of **Spring Boot** given the OAuth2 callback path `/login/oauth2/code/github` (Spring Security's standard OAuth2 login pattern) and servlet port 8080 — **inferred**, not stated verbatim in fetched docs.
- **Frontend:** **Vue.js** SPA (Vue + JavaScript ~24% combined).
- **Storage / cache:** In-memory cache plus, since **v5.0.0**, **SQLite as a second-level cache** and metrics time-series store.
- **GitHub access:** Polls the **GitHub REST API** (default base `https://api.github.com`, overridable for GitHub Enterprise via `DOMAIN_NAME`). It does **not** use webhooks — it is poll/cache based. Cache TTL configurable via `CACHE_EXPIRES_AFTER` (default 60s); periodic background scanning via `PERIODIC_SCAN_CRON_SCHEDULE` (v3.1.0+).

## GitHub Actions integration

- **Auth to GitHub:** a **Personal Access Token** with the **`repo`** scope (classic-token scope; needed for private repos and full status). Provided via `GITHUB_ACCESS_TOKEN`. When GitHub OAuth2 login is enabled, the logged-in user's GitHub token can be used instead.
- **Model:** **polling, not webhooks.** Responses cached (configurable seconds) explicitly to avoid hitting GitHub's authenticated REST limit (5,000 req/hr). GitactionBoard's own README states caching is to "avoid rate limits." It does not document ETag/304 conditional-request usage specifically (general GitHub best practice context: [GitHub Docs – REST rate limits](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api)).
- **Data surfaced:** workflow runs and their statuses per repo/workflow, individual workflow **jobs** (can be hidden per-job), branch + triggering-event metadata, plus secret-scan and code-scan alert lists. Reliability/performance **metrics** are derived and stored in SQLite.

## CCTray and other CI sources

- **CCTray supported** — this is a first-class feature. Endpoints `/v1/cctray.xml` (XML, the standard CCTray feed format) and `/v1/cctray` (JSON equivalent). Branch info added to these responses in recent versions. This means GitactionBoard acts as a **GitHub Actions → CCTray adapter**, consumable by CCTray clients (ccmenu, BuildNotify, CCTray, nevergreen, etc.).
- **Other CI sources: none.** GitactionBoard is **GitHub Actions only** — no Jenkins/CircleCI/GitLab ingestion. (It *produces* CCTray; it does not aggregate other CIs.) Documented in CHANGELOG summary and README.

Related but **separate** projects found during research (not part of GitactionBoard, possible alternatives/inspiration): [`idealo/cctray-hub`](https://github.com/idealo/cctray-hub), [`mansab/github-cctray`](https://github.com/mansab/github-cctray), [`joejag/github-cctray`](https://github.com/joejag/github-cctray).

## Configuration (env vars — verbatim from USAGE.md)

| Env var | Purpose | Default |
|---|---|---|
| `REPO_OWNER_NAME` | Org or username owning the repos | required |
| `REPO_NAMES` | List of repository names to monitor | required |
| `GITHUB_ACCESS_TOKEN` | PAT (scope `repo`); needed for private repos when OAuth2 off | none |
| `DOMAIN_NAME` | GitHub API base (set for GH Enterprise) | `https://api.github.com` |
| `CACHE_EXPIRES_AFTER` | Cache TTL, seconds | `60` |
| `GITHUB_OAUTH2_CLIENT_ID` | GitHub OAuth2 app client ID | none |
| `GITHUB_OAUTH2_CLIENT_SECRET` | GitHub OAuth2 app client secret | none |
| `BASIC_AUTH_USER_DETAILS_FILE_PATH` | Path to bcrypt `username:password` creds file | none |
| `MS_TEAMS_NOTIFICATIONS_WORKFLOW_URL` | MS Teams workflow webhook URL (v5.0.0+) | none |
| `ENABLE_GITHUB_SECRETS_SCAN_ALERTS_MONITORING` | Show secret-scan alerts | `false` |
| `ENABLE_GITHUB_CODE_SCAN_ALERTS_MONITORING` | Show code-scan/code-standard alerts | `false` |
| `PERIODIC_SCAN_CRON_SCHEDULE` | Cron for background scans (v3.1.0+) | none |

**Repo/workflow selection:** by `REPO_OWNER_NAME` + `REPO_NAMES` (explicit list). No documented per-workflow include/exclude config beyond UI-level job hiding (so workflow granularity appears UI-side, not config-side — flagged as a likely limitation).

**Auth model (for the dashboard itself):** three modes — (a) no auth (demo), (b) **built-in basic auth** via a bcrypt creds file, (c) **GitHub OAuth2 login** (callback URL `<homepage>/login/oauth2/code/github`).

## HTTP API (for ghticktick consumption)

GitactionBoard exposes a small, **stable, documented JSON/XML API** — directly useful as a programmatic source:

| Endpoint | Format | Content |
|---|---|---|
| `GET /v1/cctray.xml` | XML | CCTray-spec project list with build status, last build label, activity, **branch** |
| `GET /v1/cctray` | JSON | Same data as JSON (easier to parse than XML) |
| `GET /v1/alerts/secrets` | JSON | Secret-scanning alerts |
| `GET /v1/alerts/code-standard-violations` | JSON | Code-scanning / code-standard violations |

For **ghticktick**, **`GET /v1/cctray` (JSON)** is the recommended integration point: it gives workflow/project name, status (success/failure), and branch in a parse-friendly shape, behind whatever auth mode is configured. Note: requests must satisfy the configured dashboard auth (basic-auth header or OAuth2 session) — there is **no documented separate API token**; this is an integration consideration. (The metrics dashboard appears UI-driven off SQLite; **no public `/v1/metrics` endpoint is documented** — do not assume one.)

Default service port: **8080** (container maps `-p <host>:8080`).

## Deployment

- **Docker** (primary): `docker run -p <port>:8080 -e REPO_OWNER_NAME=... -e REPO_NAMES=... -it ottoopensource/gitactionboard:<tag>` — multi-arch images.
- **Self-host the Java app** directly (it's a Spring-Boot-style JAR — inferred; build from source via repo, Gradle/Java).
- **Hosted SaaS: none** — there is only the mock-data GitHub Pages demo; you run your own instance.

## Caveats / limitations

- **Polling-only**, no webhook push → status latency bounded by `CACHE_EXPIRES_AFTER` + scan cadence; tune cache vs. GitHub rate-limit tradeoff.
- **GitHub Actions only**; not a multi-CI aggregator.
- **No dedicated API auth token** documented — programmatic consumers must use basic-auth creds or an OAuth2 session, or run the instance with auth disabled on a trusted network.
- PAT uses broad **classic `repo`** scope (no documented fine-grained-token guidance) — security consideration for ghticktick deployments.
- Repo selection is an explicit static list via env vars; no documented org-wide auto-discovery.

## Open questions / ambiguities

1. Spring Boot specifically? Strongly inferred from OAuth2 path + Java + 8080, **not stated verbatim** in fetched docs — verify in `build.gradle`/source if it matters.
2. Does `/v1/cctray*` require auth, or is it exempt? Docs don't explicitly state whether the CCTray feed bypasses dashboard auth (many CCTray tools assume an unauthenticated or basic-auth feed). **Needs source/code check** — material for ghticktick.
3. Any pagination/limits on `/v1/cctray` for many repos? Undocumented.
4. Fine-grained PAT support / minimal scopes — undocumented; only classic `repo` mentioned.
5. No documented machine-readable metrics endpoint — confirm whether reliability metrics are queryable via API or UI-only.
6. "Screensaver/TV mode" — not a documented named feature; the dashboard is full-screen and CCTray covers radiator use cases (inference).

**Recommended next step for ghticktick:** run the `ottoopensource/gitactionboard` container locally, hit `GET /v1/cctray` (JSON), and inspect the exact field schema + auth behavior — that endpoint is the natural bridge into TickTick task creation/closing.

Sources: [otto-de/gitactionboard](https://github.com/otto-de/gitactionboard) · [README](https://github.com/otto-de/gitactionboard/blob/main/README.md) · [USAGE.md](https://raw.githubusercontent.com/otto-de/gitactionboard/main/USAGE.md) · [CHANGELOG.md](https://github.com/otto-de/gitactionboard/blob/main/CHANGELOG.md) · [Docker Hub](https://hub.docker.com/r/ottoopensource/gitactionboard) · [Maintainer Medium post](https://medium.com/@suman.maity112/gitaction-board-the-ultimate-dashboard-for-github-action-2863ab7d9f16) · [GitHub REST rate limits](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api)
