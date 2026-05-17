import { describe, it, expect, afterEach } from 'vitest';
import { promises as fs } from 'node:fs';
import { withTempConfigDir } from './helpers.js';
import { configFilePath } from '../src/config/paths.js';
import { loadConfig, saveConfig, DEFAULT_CONFIG } from '../src/config/config.js';

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => {
  await cleanup?.();
  cleanup = undefined;
});

describe('config', () => {
  it('returns defaults when no config file exists', async () => {
    const t = await withTempConfigDir();
    cleanup = t.cleanup;
    expect(await loadConfig()).toEqual(DEFAULT_CONFIG);
  });

  it('merges a partial file over defaults', async () => {
    const t = await withTempConfigDir();
    cleanup = t.cleanup;
    await fs.writeFile(
      configFilePath(),
      JSON.stringify({ ticktickProjectName: 'GH', ticktickHost: 'dida365' }),
    );
    const cfg = await loadConfig();
    expect(cfg.ticktickProjectName).toBe('GH');
    expect(cfg.ticktickHost).toBe('dida365');
    expect(cfg.pushLookbackDays).toBe(14); // default preserved
  });

  it('round-trips via saveConfig', async () => {
    const t = await withTempConfigDir();
    cleanup = t.cleanup;
    const next = { ...DEFAULT_CONFIG, resolvedTicktickProjectId: 'proj-123' };
    await saveConfig(next);
    expect(await loadConfig()).toEqual(next);
    const st = await fs.stat(configFilePath());
    expect(st.mode & 0o777).toBe(0o600);
  });
});
