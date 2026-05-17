import os from 'node:os';
import path from 'node:path';
import { promises as fs } from 'node:fs';

/** Create a fresh tmp dir, point GHTT_CONFIG_DIR at it, return cleanup. */
export async function withTempConfigDir(): Promise<{ dir: string; cleanup: () => Promise<void> }> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ghtt-test-'));
  const prev = process.env.GHTT_CONFIG_DIR;
  process.env.GHTT_CONFIG_DIR = dir;
  return {
    dir,
    cleanup: async () => {
      if (prev === undefined) delete process.env.GHTT_CONFIG_DIR;
      else process.env.GHTT_CONFIG_DIR = prev;
      await fs.rm(dir, { recursive: true, force: true });
    },
  };
}
