import { ensureConfigDir, dbPath } from '../config/paths.js';
import { loadConfig } from '../config/config.js';
import { openDb, migrate } from '../db/db.js';
import { getPingById } from '../db/repo.js';
import { enrichPing } from '../enrich/enrich.js';
import { renderSite } from '../site/render.js';
import { makeTickTickClient } from '../ticktick/client.js';
import { loadTickTickToken } from '../ticktick/auth.js';
import { log } from '../log.js';

function readStdin(): Promise<string> {
  return new Promise((resolve, reject) => {
    let buf = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (c) => (buf += c));
    process.stdin.on('end', () => resolve(buf));
    process.stdin.on('error', reject);
  });
}

// `ghtt enrich <ping-id>` — research markdown is read from stdin (OpenClaw is
// the LLM and pipes the content; ghtt only persists/renders it, §4).
export async function runEnrich(argv: string[]): Promise<number> {
  const id = Number(argv[3]);
  if (!Number.isInteger(id) || id <= 0) {
    log.error('usage: ghtt enrich <ping-id>  (research markdown on stdin)');
    return 2;
  }

  const markdown = (await readStdin()).trim();
  if (!markdown) {
    log.error('enrich: no markdown on stdin');
    return 2;
  }

  const cfg = await loadConfig();
  await ensureConfigDir();
  const db = openDb(dbPath());
  migrate(db);
  try {
    if (!getPingById(db, id)) {
      log.error(`enrich: no ping with id ${id}`);
      return 1;
    }

    const token = await loadTickTickToken();
    if (!token) log.warn('TickTick not configured — task body relink skipped.');

    const res = await enrichPing({
      db,
      pingId: id,
      markdown,
      publicBaseUrl: cfg.publicBaseUrl,
      ticktick: token ? makeTickTickClient(token) : undefined,
      now: new Date(),
    });

    try {
      await renderSite(db, {
        docRoot: cfg.siteDocRoot,
        publicBaseUrl: cfg.publicBaseUrl,
        ticktickHost: cfg.ticktickHost,
        resolvedTicktickProjectId: cfg.resolvedTicktickProjectId,
        now: new Date(),
      });
    } catch (err) {
      log.warn(`site render failed (db is source of truth; next sync retries): ${String(err)}`);
    }

    log.line(`enriched ping ${id} → ${res.publicUrl}${res.relinked ? ' (TickTick relinked)' : ''}`);
    return 0;
  } finally {
    db.close();
  }
}
