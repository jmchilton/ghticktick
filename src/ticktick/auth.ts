import { promises as fs } from 'node:fs';
import { ticktickTokenPath, writeSecretFile } from '../config/paths.js';
import { tickTickHosts } from './hosts.js';
import type { TickTickHostId, TickTickToken } from './types.js';

export const TICKTICK_SCOPE = 'tasks:write tasks:read';

export function buildAuthorizeUrl(p: {
  host: TickTickHostId;
  clientId: string;
  redirectUri: string;
  state: string;
}): string {
  const { authBase } = tickTickHosts(p.host);
  const q = new URLSearchParams({
    client_id: p.clientId,
    scope: TICKTICK_SCOPE,
    response_type: 'code',
    redirect_uri: p.redirectUri,
    state: p.state,
  });
  return `${authBase}/oauth/authorize?${q.toString()}`;
}

interface RawToken {
  access_token: string;
  token_type?: string;
  expires_in?: number;
  scope?: string;
  refresh_token?: string;
}

/**
 * Exchange the auth code. Token-endpoint client-auth method is unconfirmed
 * (research §1.2): try POST-body creds first, fall back to HTTP Basic on 4xx.
 */
export async function exchangeCodeForToken(
  p: {
    host: TickTickHostId;
    clientId: string;
    clientSecret: string;
    code: string;
    redirectUri: string;
  },
  deps: { fetchImpl?: typeof fetch; now?: () => Date } = {},
): Promise<TickTickToken> {
  const doFetch = deps.fetchImpl ?? fetch;
  const now = deps.now ?? (() => new Date());
  const { authBase } = tickTickHosts(p.host);
  const url = `${authBase}/oauth/token`;

  const baseBody = {
    code: p.code,
    grant_type: 'authorization_code',
    scope: TICKTICK_SCOPE,
    redirect_uri: p.redirectUri,
  };

  // Attempt 1: client creds in the form body.
  let res = await doFetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      ...baseBody,
      client_id: p.clientId,
      client_secret: p.clientSecret,
    }).toString(),
  });

  // Attempt 2 (fallback): HTTP Basic, creds out of the body.
  if (!res.ok) {
    const basic = Buffer.from(`${p.clientId}:${p.clientSecret}`).toString('base64');
    res = await doFetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        authorization: `Basic ${basic}`,
      },
      body: new URLSearchParams(baseBody).toString(),
    });
  }

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`TickTick token exchange failed (${res.status}): ${text}`);
  }

  const raw = (await res.json()) as RawToken;
  if (!raw.access_token) throw new Error('TickTick token response missing access_token');

  return {
    accessToken: raw.access_token,
    tokenType: raw.token_type ?? 'bearer',
    expiresIn: raw.expires_in ?? 0,
    obtainedAt: now().toISOString(),
    scope: raw.scope ?? TICKTICK_SCOPE,
    host: p.host,
    refreshToken: raw.refresh_token,
  };
}

export function tokenExpiryDate(t: TickTickToken): Date {
  return new Date(new Date(t.obtainedAt).getTime() + t.expiresIn * 1000);
}

/** Long-lived (~6mo) tokens with no reliable refresh → warn before expiry. */
export function isTokenExpiringSoon(t: TickTickToken, now: Date, warnDays: number): boolean {
  return now.getTime() >= tokenExpiryDate(t).getTime() - warnDays * 86_400_000;
}

export async function loadTickTickToken(): Promise<TickTickToken | undefined> {
  try {
    return JSON.parse(await fs.readFile(ticktickTokenPath(), 'utf8')) as TickTickToken;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw err;
  }
}

export async function saveTickTickToken(t: TickTickToken): Promise<void> {
  await writeSecretFile(ticktickTokenPath(), JSON.stringify(t, null, 2) + '\n');
}
