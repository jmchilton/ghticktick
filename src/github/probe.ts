import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

// Auth = reuse `gh auth token` (requirements §6). No PAT fallback.
export async function getGithubToken(): Promise<string> {
  try {
    const { stdout } = await execFileAsync('gh', ['auth', 'token']);
    const token = stdout.trim();
    if (!token) throw new Error('`gh auth token` returned empty output');
    return token;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`could not obtain GitHub token via \`gh auth token\`: ${msg}`);
  }
}

/** Returns the HTTP status of a minimal GET /notifications probe. */
export async function probeNotifications(token: string): Promise<number> {
  const res = await fetch('https://api.github.com/notifications?per_page=1', {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'ghticktick',
    },
  });
  return res.status;
}
