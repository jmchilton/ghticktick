# ghticktick — OpenClaw & deployment runbook

Operational glue that lives **outside** `ghtt` code (decision Q10): the cron schedule, the OpenClaw agent prompt, and nginx/doc-root provisioning. Set up once on the VPS.

## 1. One-time setup (VPS)

```sh
pnpm install && pnpm build           # in the ghticktick checkout
./bin/ghtt doctor                    # expect github-token + github-notifications pass
gh auth refresh -s notifications     # only if doctor flags the notifications scope
./bin/ghtt auth ticktick             # one-time OAuth2 consent (opens a local listener)
./bin/ghtt doctor                    # ticktick-token should now pass
```

Put `bin/ghtt` on `PATH` (or use an absolute path in the cron command below).

## 2. Doc-root + nginx (deployment scope)

`ghtt` only writes files into the configured doc-root (`siteDocRoot`, default `/var/www/github.jmchilton.net/`); it does **not** provision it.

```sh
sudo mkdir -p /var/www/github.jmchilton.net
sudo chown "$USER" /var/www/github.jmchilton.net   # the cron user must be able to write/rename
```

nginx server block (static, no auth — safe only because of §1):

```nginx
server {
  listen 443 ssl;
  server_name github.jmchilton.net;
  root /var/www/github.jmchilton.net;
  index index.html;
  location / { try_files $uri $uri/ =404; }
  # rendered research docs live under /research/
}
```

The renderer writes to a sibling temp dir and swaps it in with two renames, so nginx never serves a half-written or stale site.

## 3. Cron (OpenClaw, CLI-only, set once)

```sh
openclaw cron add --name "ghtt sync" --cron "0 */3 * * *" \
  --tz America/Chicago --session isolated --message "<agent prompt below>"
```

The scheduled run is the **deterministic CLI**, not an agent turn; the agent turn only does the selective enrichment / verdicts the CLI's JSON asks for.

## 4. Agent prompt template

> Run `ghtt sync --json` and parse stdout as JSON.
>
> For each item in `.pending.enrichCandidates`: apply your own judgement (long / multi-participant / a real ask worth a briefing). If warranted, generate a concise research markdown doc and pipe it on **stdin** to `ghtt enrich <pingId>`, e.g. `printf '%s' "$MARKDOWN" | ghtt enrich 42`. Skip the rest — no doc, no token spend. **`ghtt enrich` reads the markdown only from stdin; there is no content flag.**
>
> For each item in `.pending.verdictCandidates`: inspect the failing branch's CI, decide real failure vs noise/flaky/infra, and run `ghtt ci-verdict <branchId> --real --reason "<why>"` or `--noise --reason "<why>"`.
>
> Do not write SQLite/TickTick/files yourself — only via `ghtt` subcommands. `ghtt pending --json` re-queries the same worklist idempotently if you need it again.

## 5. Watch-items (see implementation-plan §7)

- TickTick token has no reliable refresh (~6-mo). `sync`/`doctor` warn ~14 days out → re-run `ghtt auth ticktick`.
- TickTick token-endpoint auth (body vs Basic) and the task deep-link URL format are best-effort — verify at first real use.
- Visibility flip / repo deletion: SQLite + site are purged, but an already-created TickTick task is **not** deleted (accepted limitation, requirements §1).
- Pin the OpenClaw version and verify `openclaw cron` behavior on the installed build before relying on it.
