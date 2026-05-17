import { promises as fs } from 'node:fs';
import { configFilePath, ensureConfigDir, writeSecretFile } from './paths.js';

export type TicktickHost = 'ticktick' | 'dida365';

export interface Config {
  ticktickProjectName: string;
  ticktickHost: TicktickHost;
  siteDocRoot: string;
  publicBaseUrl: string;
  pushLookbackDays: number;
  notificationsFirstRunSeedDays: number;
  cronNote: string;
  resolvedTicktickProjectId: string | null;
}

// Defaults per requirements §13.
export const DEFAULT_CONFIG: Config = {
  ticktickProjectName: 'GitHub',
  ticktickHost: 'ticktick',
  siteDocRoot: '/var/www/github.jmchilton.net/',
  publicBaseUrl: 'https://github.jmchilton.net',
  pushLookbackDays: 14,
  notificationsFirstRunSeedDays: 7,
  cronNote: 'every 3h',
  resolvedTicktickProjectId: null,
};

export async function loadConfig(): Promise<Config> {
  try {
    const raw = await fs.readFile(configFilePath(), 'utf8');
    const parsed = JSON.parse(raw) as Partial<Config>;
    return { ...DEFAULT_CONFIG, ...parsed };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { ...DEFAULT_CONFIG };
    throw err;
  }
}

export async function saveConfig(cfg: Config): Promise<void> {
  await ensureConfigDir();
  await writeSecretFile(configFilePath(), JSON.stringify(cfg, null, 2) + '\n');
}
