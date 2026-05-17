import { promises as fs, constants as fsConstants } from 'node:fs';
import path from 'node:path';
import {
  configDir,
  dbPath,
  ensureConfigDir,
  ensureResearchDir,
  researchDir,
} from '../config/paths.js';
import { loadConfig } from '../config/config.js';
import { openDb, migrate } from '../db/db.js';
import { loadTickTickToken, isTokenExpiringSoon, tokenExpiryDate } from '../ticktick/auth.js';

const TICKTICK_WARN_DAYS = 14;

export type CheckStatus = 'pass' | 'warn' | 'fail';

export interface CheckResult {
  name: string;
  status: CheckStatus;
  detail: string;
}

// Seam: prod wires real probes; tests inject 200/403/throw.
export interface DoctorDeps {
  getGithubToken: () => Promise<string>;
  probeNotifications: (token: string) => Promise<number>;
}

export async function runDoctor(deps: DoctorDeps): Promise<CheckResult[]> {
  const checks: CheckResult[] = [];

  let token: string | null = null;
  try {
    token = await deps.getGithubToken();
    checks.push({ name: 'github-token', status: 'pass', detail: 'obtained via `gh auth token`' });
  } catch (err) {
    checks.push({ name: 'github-token', status: 'fail', detail: errMsg(err) });
  }

  if (token) {
    try {
      const status = await deps.probeNotifications(token);
      if (status === 200) {
        checks.push({
          name: 'github-notifications',
          status: 'pass',
          detail: 'GET /notifications → 200',
        });
      } else if (status === 403) {
        checks.push({
          name: 'github-notifications',
          status: 'fail',
          detail: 'GET /notifications → 403. Run: gh auth refresh -s notifications',
        });
      } else {
        checks.push({
          name: 'github-notifications',
          status: 'fail',
          detail: `GET /notifications → ${status} (expected 200)`,
        });
      }
    } catch (err) {
      checks.push({ name: 'github-notifications', status: 'fail', detail: errMsg(err) });
    }
  }

  try {
    await ensureConfigDir();
    const st = await fs.stat(configDir());
    const mode = st.mode & 0o777;
    if (mode === 0o700) {
      checks.push({ name: 'config-dir', status: 'pass', detail: `${configDir()} (0700)` });
    } else {
      checks.push({
        name: 'config-dir',
        status: 'warn',
        detail: `${configDir()} mode ${mode.toString(8)} (expected 700)`,
      });
    }
  } catch (err) {
    checks.push({ name: 'config-dir', status: 'fail', detail: errMsg(err) });
  }

  try {
    await loadConfig();
    checks.push({ name: 'config', status: 'pass', detail: 'loaded (defaults applied)' });
  } catch (err) {
    checks.push({ name: 'config', status: 'fail', detail: errMsg(err) });
  }

  try {
    await ensureConfigDir();
    const db = openDb(dbPath());
    const applied = migrate(db);
    db.close();
    checks.push({
      name: 'database',
      status: 'pass',
      detail: applied.length ? `migrated: ${applied.join(', ')}` : 'schema up to date',
    });
  } catch (err) {
    checks.push({ name: 'database', status: 'fail', detail: errMsg(err) });
  }

  try {
    const cfg = await loadConfig();
    const token = await loadTickTickToken();
    if (!token) {
      checks.push({
        name: 'ticktick-token',
        status: 'warn',
        detail: 'not configured — run `ghtt auth ticktick`',
      });
    } else if (isTokenExpiringSoon(token, new Date(), TICKTICK_WARN_DAYS)) {
      checks.push({
        name: 'ticktick-token',
        status: 'warn',
        detail: `expires ~${tokenExpiryDate(token).toISOString().slice(0, 10)} — re-run \`ghtt auth ticktick\``,
      });
    } else {
      checks.push({
        name: 'ticktick-token',
        status: 'pass',
        detail: `valid (host ${token.host}, expires ~${tokenExpiryDate(token).toISOString().slice(0, 10)})`,
      });
    }

    try {
      await ensureResearchDir();
      const mode = (await fs.stat(researchDir())).mode & 0o777;
      checks.push(
        mode === 0o700
          ? { name: 'research-dir', status: 'pass', detail: `${researchDir()} (0700)` }
          : {
              name: 'research-dir',
              status: 'warn',
              detail: `${researchDir()} mode ${mode.toString(8)} (expected 700)`,
            },
      );
    } catch (err) {
      checks.push({ name: 'research-dir', status: 'fail', detail: errMsg(err) });
    }

    // Doc-root provisioning is deployment scope (Q10) — absence is a warning,
    // not a failure: `sync` only writes into it once it exists & is writable.
    const docRoot = cfg.siteDocRoot;
    const writable = async (p: string): Promise<boolean> =>
      fs
        .access(p, fsConstants.W_OK)
        .then(() => true)
        .catch(() => false);
    if (await writable(docRoot)) {
      checks.push({ name: 'site-doc-root', status: 'pass', detail: `${docRoot} (writable)` });
    } else if (await writable(path.dirname(docRoot))) {
      checks.push({
        name: 'site-doc-root',
        status: 'pass',
        detail: `${docRoot} (will be created on render)`,
      });
    } else {
      checks.push({
        name: 'site-doc-root',
        status: 'warn',
        detail: `${docRoot} not writable — provision at deploy (runbook, Q10)`,
      });
    }
  } catch (err) {
    checks.push({ name: 'ticktick-token', status: 'fail', detail: errMsg(err) });
  }

  return checks;
}

export function checksOk(checks: CheckResult[]): boolean {
  return checks.every((c) => c.status !== 'fail');
}

function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
