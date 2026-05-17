import { describe, it, expect } from 'vitest';
import { tickTickHosts } from '../src/ticktick/hosts.js';
import {
  buildAuthorizeUrl,
  exchangeCodeForToken,
  isTokenExpiringSoon,
  tokenExpiryDate,
} from '../src/ticktick/auth.js';
import { buildTaskTitle, buildTaskBody } from '../src/ticktick/task-format.js';
import { resolveProjectId } from '../src/ticktick/project.js';
import { FakeTickTick } from './fakes/ticktick.js';
import type { TickTickToken } from '../src/ticktick/types.js';

describe('hosts', () => {
  it('selects the right host set', () => {
    expect(tickTickHosts('ticktick').apiBase).toBe('https://api.ticktick.com/open/v1');
    expect(tickTickHosts('dida365').authBase).toBe('https://dida365.com');
  });
});

describe('buildAuthorizeUrl', () => {
  it('includes scope, response_type, redirect_uri, state', () => {
    const u = new URL(
      buildAuthorizeUrl({
        host: 'ticktick',
        clientId: 'cid',
        redirectUri: 'http://127.0.0.1:8765/callback',
        state: 'xyz',
      }),
    );
    expect(u.origin + u.pathname).toBe('https://ticktick.com/oauth/authorize');
    expect(u.searchParams.get('client_id')).toBe('cid');
    expect(u.searchParams.get('scope')).toBe('tasks:write tasks:read');
    expect(u.searchParams.get('response_type')).toBe('code');
    expect(u.searchParams.get('redirect_uri')).toBe('http://127.0.0.1:8765/callback');
    expect(u.searchParams.get('state')).toBe('xyz');
  });
});

describe('exchangeCodeForToken — body→Basic fallback', () => {
  const params = {
    host: 'ticktick' as const,
    clientId: 'cid',
    clientSecret: 'sec',
    code: 'c',
    redirectUri: 'http://127.0.0.1:8765/callback',
  };
  const ok = () =>
    new Response(JSON.stringify({ access_token: 'AT', expires_in: 100, scope: 's' }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });

  it('uses body creds when the first attempt succeeds', async () => {
    const seen: Array<Record<string, string>> = [];
    const fetchImpl = (async (_u, init) => {
      seen.push((init?.headers as Record<string, string>) ?? {});
      return ok();
    }) as typeof fetch;
    const tok = await exchangeCodeForToken(params, {
      fetchImpl,
      now: () => new Date('2026-05-17T00:00:00Z'),
    });
    expect(tok.accessToken).toBe('AT');
    expect(seen).toHaveLength(1);
    expect(seen[0]?.authorization).toBeUndefined();
  });

  it('falls back to HTTP Basic when the body attempt 4xxs', async () => {
    let call = 0;
    const seen: Array<Record<string, string>> = [];
    const fetchImpl = (async (_u, init) => {
      call++;
      seen.push((init?.headers as Record<string, string>) ?? {});
      if (call === 1) return new Response('bad', { status: 400 });
      return ok();
    }) as typeof fetch;
    const tok = await exchangeCodeForToken(params, { fetchImpl });
    expect(tok.accessToken).toBe('AT');
    expect(call).toBe(2);
    expect(seen[1]?.authorization).toBe('Basic ' + Buffer.from('cid:sec').toString('base64'));
  });

  it('throws when both attempts fail', async () => {
    const fetchImpl = (async () => new Response('nope', { status: 401 })) as typeof fetch;
    await expect(exchangeCodeForToken(params, { fetchImpl })).rejects.toThrow(
      /token exchange failed/,
    );
  });
});

describe('token expiry', () => {
  const tok: TickTickToken = {
    accessToken: 'x',
    tokenType: 'bearer',
    expiresIn: 100 * 86_400, // 100 days
    obtainedAt: '2026-01-01T00:00:00Z',
    scope: 's',
    host: 'ticktick',
    refreshToken: undefined,
  };
  it('computes expiry date', () => {
    expect(tokenExpiryDate(tok).toISOString()).toBe('2026-04-11T00:00:00.000Z');
  });
  it('warns within the window, not before', () => {
    expect(isTokenExpiringSoon(tok, new Date('2026-04-05T00:00:00Z'), 14)).toBe(true);
    expect(isTokenExpiringSoon(tok, new Date('2026-02-01T00:00:00Z'), 14)).toBe(false);
  });
});

describe('task-format', () => {
  it('title = thread title + repo', () => {
    expect(buildTaskTitle({ title: 'Fix bug', repo: 'o/r' })).toBe('Fix bug — o/r');
  });
  it('body has GitHub link + ref, research only when present', () => {
    expect(buildTaskBody({ url: 'https://gh/x', readableRef: 'o/r#1:issue' })).toBe(
      'GitHub: https://gh/x\nRef: o/r#1:issue',
    );
    expect(
      buildTaskBody({ url: 'u', readableRef: 'r', researchUrl: 'https://site/research/x' }),
    ).toContain('Research: https://site/research/x');
  });
});

describe('resolveProjectId', () => {
  it('returns the cached id without any API call', async () => {
    const c = new FakeTickTick();
    const id = await resolveProjectId(
      c,
      { ticktickProjectName: 'GitHub', resolvedTicktickProjectId: 'cached' },
      async () => {
        throw new Error('should not persist');
      },
    );
    expect(id).toBe('cached');
    expect(c.calls).toEqual([]);
  });

  it('finds an existing project by name and caches it', async () => {
    const c = new FakeTickTick({ projects: [{ id: 'p9', name: 'GitHub' }] });
    let persisted: string | undefined;
    const id = await resolveProjectId(
      c,
      { ticktickProjectName: 'GitHub', resolvedTicktickProjectId: null },
      async (pid) => {
        persisted = pid;
      },
    );
    expect(id).toBe('p9');
    expect(persisted).toBe('p9');
    expect(c.calls).toEqual(['listProjects']);
  });

  it('auto-creates the project when absent', async () => {
    const c = new FakeTickTick();
    const id = await resolveProjectId(
      c,
      { ticktickProjectName: 'GitHub', resolvedTicktickProjectId: null },
      async () => {},
    );
    expect(id).toBe('proj-1');
    expect(c.calls).toEqual(['listProjects', 'createProject:GitHub']);
  });
});
