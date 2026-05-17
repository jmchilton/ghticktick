import { ensureConfigDir, dbPath } from '../config/paths.js';
import { loadConfig, saveConfig } from '../config/config.js';
import { openDb, migrate } from '../db/db.js';
import { getGithubToken, probeNotifications } from '../github/probe.js';
import { makeOctokitClient } from '../github/client.js';
import { ingestPings, type IngestSummary } from '../pipeline/ingest-pings.js';
import { trackBranches, type BranchTrackSummary } from '../pipeline/branch-track.js';
import { syncTickTick, type TickTickSyncSummary } from '../pipeline/ticktick-sync.js';
import { makeTickTickClient } from '../ticktick/client.js';
import { loadTickTickToken, isTokenExpiringSoon, tokenExpiryDate } from '../ticktick/auth.js';
import { renderSite } from '../site/render.js';
import { buildPending, type PendingSummary } from '../pipeline/pending.js';
import { log } from '../log.js';

export interface SyncOptions {
  json: boolean;
}

const TOKEN_WARN_DAYS = 14;

// Orchestration order (plan §4.2): preflight → ingest pings → branch tracking
// → TickTick upsert → JSON/text summary. Site render is the only later-phase
// step not yet wired.
export async function runSync(opts: SyncOptions): Promise<number> {
  let token: string;
  try {
    token = await getGithubToken();
  } catch (err) {
    log.error(err instanceof Error ? err.message : String(err));
    return 1;
  }

  const status = await probeNotifications(token);
  if (status === 403) {
    log.error('GitHub token lacks notifications access. Run: gh auth refresh -s notifications');
    return 1;
  }
  if (status !== 200) {
    log.error(`GET /notifications → ${status} (expected 200); aborting.`);
    return 1;
  }

  const cfg = await loadConfig();
  await ensureConfigDir();
  const db = openDb(dbPath());
  migrate(db);
  const now = new Date();

  const gh = makeOctokitClient(token);
  let ingest: IngestSummary;
  let branches: BranchTrackSummary;
  let ticktick: TickTickSyncSummary | null = null;
  let pending: PendingSummary | null = null;
  try {
    ingest = await ingestPings({
      db,
      client: gh,
      now,
      notifSeedDays: cfg.notificationsFirstRunSeedDays,
      searchSeedDays: cfg.notificationsFirstRunSeedDays,
    });

    branches = await trackBranches({
      db,
      client: gh,
      now,
      lookbackDays: cfg.pushLookbackDays,
    });

    const ttToken = await loadTickTickToken();
    if (!ttToken) {
      log.warn('TickTick not configured — run `ghtt auth ticktick`. Skipping TickTick sync.');
    } else {
      if (isTokenExpiringSoon(ttToken, now, TOKEN_WARN_DAYS)) {
        log.warn(
          `TickTick token expires ~${tokenExpiryDate(ttToken)
            .toISOString()
            .slice(0, 10)} — re-run \`ghtt auth ticktick\` soon.`,
        );
      }
      ticktick = await syncTickTick({
        db,
        client: makeTickTickClient(ttToken),
        cfg,
        now,
        persistProjectId: async (id) => {
          cfg.resolvedTicktickProjectId = id;
          await saveConfig(cfg);
        },
      });
    }

    // Site render: full regenerate + atomic publish (plan §4.2 step 7). The DB
    // is the source of truth; a render failure is logged, not fatal — next
    // sync regenerates. (§1: SQLite is public-only, so the site is too.)
    try {
      await renderSite(db, {
        docRoot: cfg.siteDocRoot,
        publicBaseUrl: cfg.publicBaseUrl,
        ticktickHost: cfg.ticktickHost,
        resolvedTicktickProjectId: cfg.resolvedTicktickProjectId,
        now,
      });
    } catch (err) {
      log.warn(`site render failed (non-fatal; next sync retries): ${String(err)}`);
    }

    // OpenClaw worklist (plan §4.2 step 9) — captured before the DB closes.
    pending = buildPending(db);
  } finally {
    db.close();
  }

  if (opts.json) {
    log.line(JSON.stringify({ ingest, branches, ticktick, pending }));
  } else {
    log.line(
      `notifications=${ingest.notificationsStatus} created=${ingest.created} ` +
        `updated=${ingest.updated} reopened=${ingest.reopened} ` +
        `resolved=${ingest.resolvedByReply} droppedPrivate=${ingest.droppedPrivate} ` +
        `purgedPings=${ingest.purgedPings}` +
        (ingest.purgedRepos.length ? ` purgedRepos=${ingest.purgedRepos.join(',')}` : ''),
    );
    log.line(
      `branches: tracked=${branches.tracked} concluded=${branches.concluded} ` +
        `concludedFailures=${branches.concludedFailures} dropped=${branches.dropped} ` +
        `needVerdict=${branches.branchesNeedingVerdict.length}`,
    );
    if (ticktick) {
      log.line(
        `ticktick: created=${ticktick.created} updated=${ticktick.updated} ` +
          `reopened=${ticktick.reopened} completionsDetected=${ticktick.completionsDetected}`,
      );
    }
  }
  return 0;
}
