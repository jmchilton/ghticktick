# ghticktick (`ghtt`)

Personal GitHub-triage → TickTick + a static dashboard. A deterministic Node/TypeScript CLI that turns the GitHub things needing your attention (public repos only) into TickTick tasks and a regenerated static site. OpenClaw schedules the runs and selectively attaches research docs; it never writes data directly.

> **Core invariant (§1): PUBLIC DATA ONLY.** Private-repo notifications, branches, and thread content are filtered out at the ingestion boundary and never reach SQLite, TickTick, research docs, or the dashboard. This is what makes a publicly-hosted dashboard safe. See `docs/requirements.md` §1 (incl. the one scoped _Accepted limitation_).

## Install / build

```sh
pnpm install
pnpm build        # tsc → dist/
./bin/ghtt --help
```

Requires Node ≥ 22 and a working `gh` login (the GitHub token is reused from `gh auth token`; the `notifications` scope is needed).

## Commands

| Command                                                       | Purpose                                                                                                                                                                                                              |
| ------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ghtt doctor`                                                 | Setup/health check: gh token + `/notifications` scope, config/dirs, DB migrate, TickTick token + expiry, doc-root writability.                                                                                       |
| `ghtt auth ticktick`                                          | One-time OAuth2 consent (local 127.0.0.1 listener) → stores the long-lived token.                                                                                                                                    |
| `ghtt sync [--json]`                                          | The deterministic pipeline: ingest → public filter → pings/branches → TickTick upsert → site regenerate. `--json` also emits the OpenClaw worklist.                                                                  |
| `ghtt pending [--json]`                                       | Idempotent on-demand re-query of the worklist (enrich + verdict candidates).                                                                                                                                         |
| `ghtt enrich <ping-id>`                                       | Persist a research doc for one ping. **Research markdown is read from stdin** (ghtt has no LLM — OpenClaw pipes the content). Writes canonical md, records path+URL, relinks the TickTick body, re-renders the site. |
| `ghtt ci-verdict <branch-id> --real\|--noise --reason <text>` | OpenClaw's real-vs-noise verdict on a concluded CI failure. `real` spawns a ping; `noise` is shown muted.                                                                                                            |
| `ghtt resolve <ping-id>`                                      | Manual force-close escape hatch (marks the ping handled).                                                                                                                                                            |

## Architecture

Deterministic core owns all data integrity (GitHub polling, the public filter, SQLite, TickTick CRUD, site regeneration). **No LLM in `ghtt`.** OpenClaw is the LLM and only ever acts through `ghtt` subcommands, preserving a single-writer invariant. State lives in `~/.config/ghtt/` (`ghtt.db`, `config`, `ticktick-token.json`, `research/`).

Deployment (cron schedule, nginx, doc-root provisioning) and the OpenClaw agent prompt: see [`docs/openclaw-runbook.md`](docs/openclaw-runbook.md). Design docs: `docs/requirements.md`, `docs/implementation-plan.md`.

## Development

```sh
pnpm test          # vitest (red-to-green; fixture-driven, fakes for GitHub/TickTick)
pnpm typecheck
pnpm lint
pnpm format
```
