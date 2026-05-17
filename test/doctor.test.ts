import { describe, it, expect, afterEach } from 'vitest';
import { withTempConfigDir } from './helpers.js';
import { runDoctor, checksOk, type CheckResult } from '../src/commands/doctor.js';

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => {
  await cleanup?.();
  cleanup = undefined;
});

function find(checks: CheckResult[], name: string): CheckResult {
  const c = checks.find((x) => x.name === name);
  if (!c) throw new Error(`no check named ${name}`);
  return c;
}

describe('runDoctor', () => {
  it('passes when token + notifications probe → 200', async () => {
    const t = await withTempConfigDir();
    cleanup = t.cleanup;
    const checks = await runDoctor({
      getGithubToken: async () => 'tok',
      probeNotifications: async () => 200,
    });
    expect(find(checks, 'github-token').status).toBe('pass');
    expect(find(checks, 'github-notifications').status).toBe('pass');
    expect(find(checks, 'config-dir').status).toBe('pass');
    expect(find(checks, 'database').status).toBe('pass');
    expect(checksOk(checks)).toBe(true);
  });

  it('warns (not fails) on TickTick/doc-root before setup; research dir is created 0700', async () => {
    const t = await withTempConfigDir();
    cleanup = t.cleanup;
    const checks = await runDoctor({
      getGithubToken: async () => 'tok',
      probeNotifications: async () => 200,
    });
    expect(find(checks, 'ticktick-token').status).toBe('warn'); // not configured yet
    expect(find(checks, 'research-dir').status).toBe('pass'); // created 0700
    expect(find(checks, 'site-doc-root').status).toBe('warn'); // /var/www absent on dev
    expect(checksOk(checks)).toBe(true); // warnings are not failures
  });

  it('fails with the gh refresh instruction on 403', async () => {
    const t = await withTempConfigDir();
    cleanup = t.cleanup;
    const checks = await runDoctor({
      getGithubToken: async () => 'tok',
      probeNotifications: async () => 403,
    });
    const n = find(checks, 'github-notifications');
    expect(n.status).toBe('fail');
    expect(n.detail).toContain('gh auth refresh -s notifications');
    expect(checksOk(checks)).toBe(false);
  });

  it('fails the token check (and skips the probe) when gh has no token', async () => {
    const t = await withTempConfigDir();
    cleanup = t.cleanup;
    let probed = false;
    const checks = await runDoctor({
      getGithubToken: async () => {
        throw new Error('gh: not logged in');
      },
      probeNotifications: async () => {
        probed = true;
        return 200;
      },
    });
    expect(find(checks, 'github-token').status).toBe('fail');
    expect(probed).toBe(false);
    expect(checks.some((c) => c.name === 'github-notifications')).toBe(false);
    expect(checksOk(checks)).toBe(false);
  });

  it('reports unexpected status codes as failures', async () => {
    const t = await withTempConfigDir();
    cleanup = t.cleanup;
    const checks = await runDoctor({
      getGithubToken: async () => 'tok',
      probeNotifications: async () => 500,
    });
    const n = find(checks, 'github-notifications');
    expect(n.status).toBe('fail');
    expect(n.detail).toContain('500');
  });
});
