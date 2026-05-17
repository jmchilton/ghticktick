import { promises as fs } from 'node:fs';
import { configDir, dbPath, ensureConfigDir } from '../config/paths.js';
import { loadConfig } from '../config/config.js';
import { openDb, migrate } from '../db/db.js';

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

  return checks;
}

export function checksOk(checks: CheckResult[]): boolean {
  return checks.every((c) => c.status !== 'fail');
}

function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
