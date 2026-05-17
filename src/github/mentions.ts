import type { ThreadComment, ThreadDetail } from './types.js';

// "Pin the real mention, detect my reply" (plan §4.2 step 2; requirements §7.2 /
// decision 5). The ping a thread represents is the most recent @viewer mention
// authored by someone else (the issue/PR body or a comment/review). The ping is
// resolved when the viewer authored any comment/review dated after that mention
// — no triviality filter. When no textual @mention is detectable (e.g. team
// mentions, or fixtures without bodies) we fall back to the last-word heuristic
// so detection degrades gracefully rather than never resolving.

const esc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** True if `text` @-mentions `login` as a standalone GitHub user mention. */
export function mentionsUser(text: string | undefined, login: string): boolean {
  if (!text) return false;
  // Not preceded by alnum/_/@///- (avoids emails, paths, @@); the login not
  // continued by alnum/- and not followed by `/` (that is an @org/team mention).
  const re = new RegExp(`(^|[^A-Za-z0-9_@/-])@${esc(login)}(?![A-Za-z0-9/-])`, 'i');
  return re.test(text);
}

const isViewer = (login: string | undefined, viewer: string): boolean =>
  !!login && login.toLowerCase() === viewer.toLowerCase();

/**
 * Timestamp of the latest @viewer mention authored by someone other than the
 * viewer (opening body or a comment), or null if none is detectable.
 */
export function pinMention(thread: ThreadDetail, viewer: string): string | null {
  let pinned: string | null = null;
  const consider = (createdAt: string | undefined): void => {
    if (createdAt && (pinned === null || createdAt > pinned)) pinned = createdAt;
  };

  if (!isViewer(thread.author, viewer) && thread.createdAt && mentionsUser(thread.body, viewer)) {
    consider(thread.createdAt);
  }
  for (const c of thread.comments) {
    if (!isViewer(c.author, viewer) && mentionsUser(c.body, viewer)) consider(c.createdAt);
  }
  return pinned;
}

function latestCommentIsViewer(comments: ThreadComment[], viewer: string): boolean {
  if (comments.length === 0) return false;
  let latest = comments[0]!;
  for (const c of comments) if (c.createdAt > latest.createdAt) latest = c;
  return isViewer(latest.author, viewer);
}

/** Did the viewer respond to the thread's pinned mention (else: last word)? */
export function isResolvedByReply(thread: ThreadDetail, viewer: string): boolean {
  const pin = pinMention(thread, viewer);
  if (pin === null) return latestCommentIsViewer(thread.comments, viewer);
  return thread.comments.some((c) => isViewer(c.author, viewer) && c.createdAt > pin);
}
