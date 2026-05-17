// THE privacy boundary (requirements §1). Fail-closed: anything whose owning
// repo is not provably public (`private === false`) is dropped. Every ingestion
// path routes through here before any persistence.

export type Visibility = { private: boolean };

/** True only when the repo is provably public. Missing/unknown → false. */
export function isPublic(v: Visibility | null | undefined): boolean {
  return !!v && v.private === false;
}

/** Keep only items whose extracted visibility is provably public. */
export function filterPublic<T>(
  items: readonly T[],
  getVisibility: (t: T) => Visibility | null | undefined,
): T[] {
  return items.filter((t) => isPublic(getVisibility(t)));
}

/**
 * Given the current visibility of repos we already track, return the repos
 * whose data must be purged: now private, or gone (404 → treat fail-closed,
 * could be deleted or flipped-then-invisible to our token).
 */
export function reposToPurge(tracked: Map<string, Visibility | 'gone'>): string[] {
  const out: string[] = [];
  for (const [repo, vis] of tracked) {
    if (vis === 'gone' || vis.private !== false) out.push(repo);
  }
  return out;
}
