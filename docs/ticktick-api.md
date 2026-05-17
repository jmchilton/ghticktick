# TickTick API Research — Background for `ghticktick`

Research date: 2026-05-16. Goal: programmatically create/update TickTick tasks (e.g. reflecting GitHub Actions status, possibly scheduled).

## TL;DR / Recommendations

- TickTick has a **real official OAuth2 "Open API"** (`developer.ticktick.com`). It is sufficient for the `ghticktick` use case: create/update/complete tasks in a project. **Use this.** It is the only path that is ToS-compliant and stable.
- The Open API is **deliberately minimal**: per-project task CRUD only. You can list projects and get one project's data (its tasks), but there is **no documented "list all tasks"/search/inbox-dump endpoint**, no webhooks, and **no documented rate limits**.
- Auth is standard OAuth2 authorization-code. **A long-lived access token (~6 months observed) is issued; refresh-token support is ambiguous** — the most-used client (`ticktick-py`) does not use refresh at all and just re-authorizes. Plan for re-auth, not silent refresh, unless you verify refresh works.
- The community resorts to an **unofficial private "v2" API** (username/password login) precisely because the Open API can't read the Inbox, can't list all tasks, and lacks habits/focus/search. `ghticktick` should not need this.
- **Dida365 is the China-region deployment of the same product/API** with different hostnames. Pick the correct host set.

---

## 1. The Official "Open API" (developer.ticktick.com)

> Note: the official docs at `https://developer.ticktick.com/docs#/openapi` are a client-side JS SPA and could not be fetched as text. The endpoint/schema facts below are corroborated across multiple independent community clients that wrap *only* the official API (`ticktick-py`, jacepark12/ticktick-mcp, jordigulley `ticks` Rust crate, Rollout's integration guide, and a spec mirror). Where a fact comes only from a mirror that also documents non-official endpoints, it's flagged.

### 1.1 Registering a developer app

- Portal: **`https://developer.ticktick.com/manage`** (linked from `https://developer.ticktick.com/`).
- Click **"+App Name"** — app name is the only required field. You receive a **Client ID** and **Client Secret**.
- Set an **OAuth Redirect URL** in the app settings. Community consensus (`ticktick-py` docs, multiple MCP servers): it **does not need to be a live/reachable URL**, but the `redirect_uri` you send in the OAuth flow **must exactly match** what's registered. Common choices: `http://127.0.0.1:8765/callback`, `http://localhost:8000/callback`.
  - Sources: [developer.ticktick.com](https://developer.ticktick.com/), [ticktick-py OAuth2 docs](https://lazeroffmichael.github.io/ticktick-py/usage/oauth2/), [jacepark12/ticktick-mcp](https://github.com/jacepark12/ticktick-mcp), [Rollout auth-flow guide](https://rollout.com/integration-guides/tick-tick/how-to-build-a-public-ticktick-integration-building-the-auth-flow).

### 1.2 OAuth2 authorization-code flow

Confirmed verbatim from `ticktick-py`'s `oauth2.py` source ([raw source](https://raw.githubusercontent.com/lazeroffmichael/ticktick-py/main/ticktick/oauth2.py)) and corroborated by Rollout/MCP servers:

**Authorize endpoint:** `https://ticktick.com/oauth/authorize`
Query params: `client_id`, `scope`, `response_type=code`, `redirect_uri`, `state`.

**Token endpoint:** `https://ticktick.com/oauth/token`
POST body: `client_id`, `client_secret`, `code`, `grant_type=authorization_code`, `scope`, `redirect_uri`.
- One spec mirror states the token call uses **HTTP Basic Auth** for client_id/secret (client creds in the `Authorization` header) ([Code-MonkeyZhang mirror](https://github.com/Code-MonkeyZhang/ticktick-mcp-enhanced/blob/main/ticktick-api-doc.md)); `ticktick-py` puts them in the POST body. Both are reported to work — treat as a thing to verify empirically (try body first; fall back to Basic).

**Scopes:** only two, almost always requested together: `tasks:read` and `tasks:write` (string `"tasks:write tasks:read"`). There is **no granular scoping** beyond these. (`ticktick-py` source; Rollout.)

**API requests:** `Authorization: Bearer {access_token}`.

### 1.3 Token lifetime & refresh — **important ambiguity**

- Token response fields reported: `access_token`, `token_type` (`bearer`), `expires_in`, `scope`, and (per some sources) `refresh_token`.
- **Observed `expires_in` ≈ 14,772,375 seconds ≈ ~171 days (~6 months)** — i.e., access tokens are very long-lived. (Community report via [ticktick-py OAuth2 docs](https://lazeroffmichael.github.io/ticktick-py/usage/oauth2/) discussion of the token dict; treat the exact number as a community observation, not a documented guarantee.)
- **Refresh token conflict:**
  - `ticktick-py` (the most widely used client) **does not use a refresh token at all**. Source comment: *"make a new request for a valid token since there is currently no refresh token."* It re-runs the full browser auth when expired ([oauth2.py](https://raw.githubusercontent.com/lazeroffmichael/ticktick-py/main/ticktick/oauth2.py)).
  - Some MCP servers (jacepark12) and the Rollout guide claim a `refresh_token` is returned and `grant_type=refresh_token` works at the same token endpoint ([jacepark12/ticktick-mcp](https://github.com/jacepark12/ticktick-mcp), [Rollout](https://rollout.com/integration-guides/tick-tick/how-to-build-a-public-ticktick-integration-building-the-auth-flow)).
  - **Resolution for `ghticktick`:** treat refresh as *unverified*. Because the access token is ~6 months long-lived, a pragmatic design is: obtain a token once (manual interactive consent), persist it (env var/secret), and **re-auth manually every few months**. If refresh truly works, add it as an optimization after empirical confirmation. **Documented fact = long-lived access token; refresh = community-disputed.**

### 1.4 Base URL & endpoints

**Base URL:** `https://api.ticktick.com/open/v1` (Dida365: `https://api.dida365.com/open/v1`).

**Officially-documented endpoint set** (corroborated across `ticktick-py`, jacepark12 MCP, `ticks` Rust crate, Rollout):

| Method | Path | Purpose |
|---|---|---|
| GET | `/open/v1/project` | List the user's projects |
| GET | `/open/v1/project/{projectId}` | Get one project |
| GET | `/open/v1/project/{projectId}/data` | Get project + its tasks + columns |
| POST | `/open/v1/project` | Create project |
| POST | `/open/v1/project/{projectId}` | Update project |
| DELETE | `/open/v1/project/{projectId}` | Delete project |
| GET | `/open/v1/project/{projectId}/task/{taskId}` | Get a task (needs both IDs) |
| POST | `/open/v1/task` | Create task |
| POST | `/open/v1/task/{taskId}` | Update task |
| POST | `/open/v1/project/{projectId}/task/{taskId}/complete` | Complete a task |
| DELETE | `/open/v1/project/{projectId}/task/{taskId}` | Delete a task |

> **Do-not-trust-without-verification:** one spec mirror ([Code-MonkeyZhang/ticktick-mcp-enhanced](https://github.com/Code-MonkeyZhang/ticktick-mcp-enhanced/blob/main/ticktick-api-doc.md)) additionally lists `POST /open/v1/task/move`, `POST /open/v1/task/completed`, `POST /open/v1/task/filter`. These are **not corroborated** by the other official-only clients and that mirror mixes Dida365/enhanced content. **Do not assume `task/filter`, `task/move`, or `task/completed` exist on the official API** — likely v2/private or Dida365-specific. There is also a commonly-cited (but only community-attested) `GET /open/v1/user/profile`-style profile/inbox-id call — verify before relying on it.

Practical consequence for `ghticktick`: to create/update a task you must know its **`projectId`**, and to fetch/update/complete/delete a specific task you generally need **both `projectId` and `taskId`**. Get/track the project ID up front (list `/project`, or use the known target project).

### 1.5 Data model (Task / Project / ChecklistItem)

Cross-corroborated field set ([spec mirror](https://github.com/Code-MonkeyZhang/ticktick-mcp-enhanced/blob/main/ticktick-api-doc.md), Rollout, ticktick-py):

**Task**
- `id`, `projectId`, `title`, `content`, `desc`
- `isAllDay` (bool)
- `startDate`, `dueDate` — format `"yyyy-MM-dd'T'HH:mm:ssZ"` (ISO-8601 with offset)
- `timeZone` (string, e.g. `America/Chicago`)
- `reminders` — array, **iCalendar trigger format**, e.g. `"TRIGGER:P0DT9H0M0S"`
- `repeatFlag` — recurrence as **iCal RRULE**, e.g. `"RRULE:FREQ=DAILY;INTERVAL=1"`
- `priority` — enum **`0` (none), `1` (low), `3` (medium), `5` (high)**
- `status` — `0` normal, `2` completed
- `completedTime`
- `sortOrder` (int64)
- `tags` — string array
- `items` — array of ChecklistItem (subtasks)
- `kind` — `TEXT` | `NOTE` | `CHECKLIST` (per mirror; verify)

**ChecklistItem (subtask):** `id`, `title`, `status` (0 normal / 1 complete), `completedTime`, `isAllDay`, `sortOrder`, `startDate`, `timeZone`.

**Project:** `id`, `name`, `color` (`#hex`), `sortOrder`, `closed` (bool), `groupId`, `viewMode` (`list|kanban|timeline`), `permission` (`read|write|comment`), `kind` (`TASK|NOTE`).

Required on create: task → `title` (+ effectively a project context/`projectId`); project → `name`.

Exposed vs. not (Open API): due/start dates, all-day, recurrence (RRULE), priority, tags, reminders, subtasks/items, content/desc are all exposed. **Not exposed via Open API:** habits, focus/pomodoro stats, trash, smart lists, global cross-project task listing, full-text search, inbox enumeration.

### 1.6 Documented limitations of the Open API

- **No "all tasks" endpoint.** You can only enumerate tasks one project at a time via `/project/{id}/data`. (Multiple community sources; e.g. [ticktick-mcp-v2 README](https://github.com/yidianyiko/ticktick-mcp-v2).)
- **Cannot read the Inbox** through the documented v1 endpoints (Inbox is a special pseudo-project; not exposed). This is the single most-cited limitation and the #1 reason people drop to the private API.
- **No search/filter endpoint** in the corroborated official set.
- **No webhooks / no push** — must poll. ([Rollout API essentials](https://rollout.com/integration-guides/tick-tick/api-essentials).)
- **No documented rate limits** — Rollout: *"there does not appear to be any official documentation … about API rate limits."* Treat as undefined; be conservative (the GitHub Actions reflector should batch/throttle).
- **No granular OAuth scopes** beyond read/write.
- Some attribute these as "v1 API" pain points implying a richer "v2" — but **v2 is the unofficial private API, not an official upgrade** (see §2).

---

## 2. Unofficial / private "v2" API (login-based)

When and why people use it: the official Open API can't read the Inbox, can't list all tasks across projects, has no search, and exposes no habits/focus data. To build full clients/MCP servers people reverse-engineer the same endpoints the web/mobile app uses.

Auth model: **username + password** (no OAuth). Login `POST https://ticktick.com/api/v2/user/signon?wc=true&remember=true` returns a session token; subsequent calls use endpoints like `https://api.ticktick.com/api/v2/batch/check/0` (full sync), `.../api/v2/batch/task` (batch task ops), `.../api/v2/task`.
- Sources: [glasslion/ticktick-python source](https://github.com/glasslion/ticktick-python/blob/master/ticktick/ticktick.py), [OliverStoll/ticktick-api-v2](https://github.com/OliverStoll/ticktick-api-v2), [yidianyiko/ticktick-mcp-v2](https://github.com/yidianyiko/ticktick-mcp-v2).

Caveats: **unofficial, undocumented, can break anytime, may violate TickTick ToS, requires storing the user's actual account password.** `ghticktick` should avoid this — the official API covers create/update/complete in a known project, which is all the GitHub-status use case needs.

---

## 3. Notable client libraries / SDKs

| Library | Lang | Auth model | Status | Notes |
|---|---|---|---|---|
| [`ticktick-py`](https://github.com/lazeroffmichael/ticktick-py) (lazeroffmichael) | Python 3.6+ | **Both**: OAuth2 (official Open API) *and* username/password (private v2). Constructor: `TickTickClient(username, password, OAuth2(...))` | Last release **v2.0.3, 2023-07-09** — effectively stale/unmaintained. | Most-referenced TickTick Python lib. Uses OAuth where the Open API supports it, falls back to private v2 for the rest. No refresh-token handling (re-auths). Maintains a local `state` cache (projects/tasks/tags/folders). |
| [`dida365`](https://pypi.org/project/dida365/) | Python | OAuth2 (official Open API) | Active-ish | Dida365/TickTick official-API wrapper; modern async. Good reference for the official flow. |
| [`OliverStoll/ticktick-api-v2`](https://github.com/OliverStoll/ticktick-api-v2) | Python | Private v2 (login) | Community | Explicitly the unofficial v2 — task/focus/habit data. |
| [`glasslion/ticktick-python`](https://github.com/glasslion/ticktick-python) | Python | Private v2 (login) | Older | Source documents the v2 endpoint constants. |
| [`jordigulley/ticks`](https://github.com/jordigulley/ticks) | Rust | OAuth2 (official Open API) | Small (~11 commits) | "Simple, ergonomic Rust wrapper for the TickTick Open API." Clean reference for the official endpoint surface. |
| [`jacepark12/ticktick-mcp`](https://github.com/jacepark12/ticktick-mcp) | Python (MCP) | OAuth2 (official) | Community | Claims automatic token refresh + stores token in `.env`; supports Dida365 via env-configurable hosts. |
| [`yidianyiko/ticktick-mcp-v2`](https://github.com/yidianyiko/ticktick-mcp-v2), [`ekkyarmandi/ticktick-mcp`](https://github.com/ekkyarmandi/ticktick-mcp) | Python (MCP) | Private v2 (login) | Community | Built on v2 specifically to get Inbox/search/filter the official API lacks. |

No mature Go library surfaced; the credible non-Python options are the Rust `ticks` crate (official API) and various MCP servers. For `ghticktick`, the cleanest references for a *correct* official-API implementation are `dida365` (Python) and `ticks` (Rust); `ticktick-py`'s `oauth2.py` is the clearest plain-language source for the exact OAuth params despite being stale.

---

## 4. Practical "how to get a token" (Open API) — step by step

1. Go to `https://developer.ticktick.com/manage`, log in, create an app, copy **Client ID** + **Client Secret**.
2. In the app, set **Redirect URL** to e.g. `http://127.0.0.1:8080/callback` (need not be live; must match exactly later).
3. Open in a browser:
   `https://ticktick.com/oauth/authorize?client_id={CLIENT_ID}&scope=tasks:read%20tasks:write&response_type=code&redirect_uri={REDIRECT_URI}&state={RANDOM}`
4. Approve consent. Browser redirects to `{REDIRECT_URI}?code={CODE}&state={RANDOM}`. Capture `code` (run a tiny local listener on that port, or read it from the URL bar).
5. Exchange:
   `POST https://ticktick.com/oauth/token` with `client_id`, `client_secret`, `code`, `grant_type=authorization_code`, `scope=tasks:read tasks:write`, `redirect_uri`.
   (If the body-creds variant 400s, retry with client_id/secret as HTTP Basic Auth — see §1.2 ambiguity.)
6. Response → `access_token` (+ `expires_in` ≈ ~6 months, possibly `refresh_token`). Persist `access_token` securely (for GitHub Actions: a repo/org **secret**).
7. Call the API: `Authorization: Bearer {access_token}` against `https://api.ticktick.com/open/v1/...`.
8. Re-run steps 3–6 to rotate when the token nears expiry (or implement refresh only after empirically confirming it works).

For a GitHub-Actions reflector specifically: the interactive consent (steps 3–4) must be done **once by a human locally**; the resulting long-lived token is what the scheduled workflow uses. There is no client-credentials/service-account grant — TickTick OAuth is user-delegated only.

---

## 5. Gotchas

- **Dida365 vs TickTick:** Dida365 (滴答清单) is the **China-region** deployment of the same app/API. Hostnames differ — use the matching *set*: TickTick → `ticktick.com` (auth) + `api.ticktick.com` (API); Dida365 → `dida365.com` + `api.dida365.com`. An account on one region does **not** work against the other's hosts. Make the host set configurable in `ghticktick`. ([jacepark12/ticktick-mcp](https://github.com/jacepark12/ticktick-mcp).)
- **redirect_uri exact match:** mismatch between the registered URL and the one sent in authorize/token is the #1 auth failure. It need not resolve, but the strings must be identical.
- **No refresh in the dominant client:** don't assume silent refresh works; design for periodic manual re-auth (token is long-lived so this is acceptable).
- **You need IDs:** task get/update/complete/delete generally require `projectId` (and often `taskId`). Resolve the target project ID once and store it.
- **No Inbox via Open API:** if `ghticktick` wants a dedicated "CI status" list, create/use a normal **Project**, not the Inbox.
- **Undefined rate limits + no webhooks:** scheduled polling/writes only; throttle and batch; don't hammer on every Actions event — coalesce.
- **Token-endpoint auth method (body vs Basic) is unconfirmed** — be ready to try both.
- **Sandbox vs prod:** there is **no separate sandbox/test environment** in any source found — you develop against the live account/API. Use a throwaway/dedicated project.
- **CORS:** the Open API is a server-to-server REST API; no documented browser-CORS support — `ghticktick` should call it from a backend/CI runner, not browser JS. (No source documents CORS allowances; treat as not browser-callable.)
- **Spec drift in third-party mirrors:** several "API docs" online conflate official + private + Dida365 + project-specific additions. Trust only endpoints corroborated by multiple *official-only* clients (§1.4 table); verify the rest against live behavior.

---

## 6. Open questions / ambiguities (to resolve empirically)

- Does the Open API actually return and honor a **`refresh_token`** (`grant_type=refresh_token`)? Sources conflict.
- Token endpoint client-auth: **POST body vs HTTP Basic** — which does TickTick accept (or both)?
- Exact `expires_in` value/policy — is ~171 days fixed, or variable?
- Is there a working **profile/inbox-id** endpoint on the official API (`/open/v1/user/...`)? Community-attested, not corroborated.
- Do `task/filter`, `task/move`, `task/completed` exist on the **official** API or only v2/Dida365/enhanced forks? (Assume **no** until verified.)
- Real **rate limits**/throttling behavior under scheduled load — undocumented; needs live probing.
- Whether `repeatFlag`/`reminders` round-trip cleanly via the Open API (community reports occasional quirks with recurrence on the official endpoints) — verify if `ghticktick` ever sets recurrence.

---

### Key sources

- [TickTick Developer portal](https://developer.ticktick.com/) · [app management](https://developer.ticktick.com/manage)
- [ticktick-py OAuth2 docs](https://lazeroffmichael.github.io/ticktick-py/usage/oauth2/) · [ticktick-py repo](https://github.com/lazeroffmichael/ticktick-py) · [oauth2.py source](https://raw.githubusercontent.com/lazeroffmichael/ticktick-py/main/ticktick/oauth2.py) · [PyPI](https://pypi.org/project/ticktick-py/)
- [Rollout — TickTick API essentials](https://rollout.com/integration-guides/tick-tick/api-essentials) · [Rollout — building the auth flow](https://rollout.com/integration-guides/tick-tick/how-to-build-a-public-ticktick-integration-building-the-auth-flow)
- [jacepark12/ticktick-mcp](https://github.com/jacepark12/ticktick-mcp) · [ekkyarmandi/ticktick-mcp](https://github.com/ekkyarmandi/ticktick-mcp) · [yidianyiko/ticktick-mcp-v2](https://github.com/yidianyiko/ticktick-mcp-v2)
- [jordigulley/ticks (Rust)](https://github.com/jordigulley/ticks) · [dida365 PyPI](https://pypi.org/project/dida365/)
- [Code-MonkeyZhang/ticktick-mcp-enhanced API doc mirror](https://github.com/Code-MonkeyZhang/ticktick-mcp-enhanced/blob/main/ticktick-api-doc.md) (use with caution — mixes official/unofficial)
- Unofficial v2: [glasslion/ticktick-python source](https://github.com/glasslion/ticktick-python/blob/master/ticktick/ticktick.py) · [OliverStoll/ticktick-api-v2](https://github.com/OliverStoll/ticktick-api-v2)
- [TickTick API Support help article](https://help.ticktick.com/articles/7055781495671095296) (referenced; content not retrievable as text)

---

**Bottom line for `ghticktick`:** build on the **official Open API** with OAuth2 authorization-code. One-time human consent → long-lived bearer token → store as a CI secret → from the scheduled workflow, `POST /open/v1/task` (create) and `POST /open/v1/task/{taskId}` (update) / `POST /open/v1/project/{projectId}/task/{taskId}/complete` against a dedicated Project (not Inbox). Avoid the private v2 API. Make host set (TickTick vs Dida365) configurable. Treat refresh-token, token-endpoint auth method, and rate limits as unknowns to confirm against the live API early.
