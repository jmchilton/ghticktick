import os from 'node:os';
import path from 'node:path';
import { promises as fs } from 'node:fs';

// Base dir overridable via GHTT_CONFIG_DIR (tests point this at a tmpdir).
export function configDir(): string {
  const override = process.env.GHTT_CONFIG_DIR;
  if (override && override.trim()) return override;
  return path.join(os.homedir(), '.config', 'ghtt');
}

export function dbPath(): string {
  return path.join(configDir(), 'ghtt.db');
}

export function configFilePath(): string {
  return path.join(configDir(), 'config');
}

export function ticktickTokenPath(): string {
  return path.join(configDir(), 'ticktick-token.json');
}

export function researchDir(): string {
  return path.join(configDir(), 'research');
}

// mkdir's mode is masked by umask, so chmod explicitly to guarantee 0700.
export async function ensureConfigDir(): Promise<string> {
  const dir = configDir();
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  await fs.chmod(dir, 0o700);
  return dir;
}

export async function ensureResearchDir(): Promise<string> {
  await ensureConfigDir();
  const dir = researchDir();
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  await fs.chmod(dir, 0o700);
  return dir;
}

export async function writeSecretFile(filePath: string, data: string): Promise<void> {
  await fs.writeFile(filePath, data, { mode: 0o600 });
  await fs.chmod(filePath, 0o600);
}
