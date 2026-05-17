import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { loadConfig } from '../config/config.js';
import { ensureConfigDir } from '../config/paths.js';
import {
  buildAuthorizeUrl,
  exchangeCodeForToken,
  saveTickTickToken,
  tokenExpiryDate,
} from '../ticktick/auth.js';
import { log } from '../log.js';

const TIMEOUT_MS = 5 * 60 * 1000;

function tryOpenBrowser(url: string): void {
  const cmd =
    process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'start' : 'xdg-open';
  try {
    spawn(cmd, [url], { stdio: 'ignore', detached: true }).unref();
  } catch {
    /* printing the URL is the reliable path */
  }
}

interface Callback {
  code: string;
  state: string;
}

function waitForCallback(port: number): {
  promise: Promise<Callback>;
  close: () => void;
} {
  let server: http.Server;
  const promise = new Promise<Callback>((resolve, reject) => {
    server = http.createServer((rq, rs) => {
      const u = new URL(rq.url ?? '/', `http://127.0.0.1:${port}`);
      if (u.pathname !== '/callback') {
        rs.statusCode = 404;
        rs.end('not found');
        return;
      }
      const code = u.searchParams.get('code');
      const state = u.searchParams.get('state');
      rs.setHeader('content-type', 'text/html');
      rs.end(
        '<html><body><h2>ghticktick</h2><p>Authorization received. You can close this tab.</p></body></html>',
      );
      if (code && state) resolve({ code, state });
      else reject(new Error(`callback missing code/state: ${u.search}`));
    });
    server.on('error', reject);
    server.listen(port, '127.0.0.1');
  });
  return { promise, close: () => server.close() };
}

export async function runAuthTickTick(): Promise<number> {
  const clientId = process.env.TICKTICK_CLIENT_ID;
  const clientSecret = process.env.TICKTICK_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    log.error(
      'Set TICKTICK_CLIENT_ID and TICKTICK_CLIENT_SECRET (from https://developer.ticktick.com/manage).',
    );
    return 1;
  }

  const cfg = await loadConfig();
  await ensureConfigDir();
  const port = Number(process.env.GHTT_TICKTICK_PORT ?? '8765');
  const redirectUri = `http://127.0.0.1:${port}/callback`;
  const state = randomBytes(16).toString('hex');
  const authorizeUrl = buildAuthorizeUrl({
    host: cfg.ticktickHost,
    clientId,
    redirectUri,
    state,
  });

  log.line(`TickTick redirect URI (must match your app registration exactly):\n  ${redirectUri}`);
  log.line(
    `\nOpen this URL to authorize (also attempting to open it for you):\n  ${authorizeUrl}\n`,
  );
  tryOpenBrowser(authorizeUrl);

  const listener = waitForCallback(port);
  const timeout = new Promise<never>((_, reject) =>
    setTimeout(() => reject(new Error('timed out waiting for OAuth callback')), TIMEOUT_MS),
  );

  let cb: Callback;
  try {
    cb = await Promise.race([listener.promise, timeout]);
  } catch (err) {
    listener.close();
    log.error(err instanceof Error ? err.message : String(err));
    return 1;
  }
  listener.close();

  if (cb.state !== state) {
    log.error('OAuth state mismatch — aborting (possible CSRF).');
    return 1;
  }

  try {
    const token = await exchangeCodeForToken({
      host: cfg.ticktickHost,
      clientId,
      clientSecret,
      code: cb.code,
      redirectUri,
    });
    await saveTickTickToken(token);
    log.success(
      `TickTick token stored. Expires ~${tokenExpiryDate(token).toISOString().slice(0, 10)}.`,
    );
    return 0;
  } catch (err) {
    log.error(err instanceof Error ? err.message : String(err));
    return 1;
  }
}
