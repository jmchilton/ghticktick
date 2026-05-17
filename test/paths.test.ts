import { describe, it, expect, afterEach } from 'vitest';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { withTempConfigDir } from './helpers.js';
import {
  configDir,
  ensureConfigDir,
  ensureResearchDir,
  writeSecretFile,
} from '../src/config/paths.js';

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => {
  await cleanup?.();
  cleanup = undefined;
});

describe('paths permissions', () => {
  it('ensureConfigDir creates the dir at mode 0700', async () => {
    const t = await withTempConfigDir();
    cleanup = t.cleanup;
    const dir = await ensureConfigDir();
    const st = await fs.stat(dir);
    expect(st.mode & 0o777).toBe(0o700);
  });

  it('ensureResearchDir creates research/ at mode 0700', async () => {
    const t = await withTempConfigDir();
    cleanup = t.cleanup;
    const dir = await ensureResearchDir();
    expect(dir).toBe(path.join(configDir(), 'research'));
    const st = await fs.stat(dir);
    expect(st.mode & 0o777).toBe(0o700);
  });

  it('writeSecretFile writes at mode 0600', async () => {
    const t = await withTempConfigDir();
    cleanup = t.cleanup;
    await ensureConfigDir();
    const secret = path.join(configDir(), 'ticktick-token.json');
    await writeSecretFile(secret, '{"access_token":"x"}');
    const st = await fs.stat(secret);
    expect(st.mode & 0o777).toBe(0o600);
    expect(await fs.readFile(secret, 'utf8')).toBe('{"access_token":"x"}');
  });
});
