import { describe, it, expect } from 'vitest';
import { isPublic, filterPublic, reposToPurge } from '../src/github/public-filter.js';

describe('isPublic (fail-closed)', () => {
  it('true only when private === false', () => {
    expect(isPublic({ private: false })).toBe(true);
  });
  it('drops private', () => {
    expect(isPublic({ private: true })).toBe(false);
  });
  it('drops unknown/missing visibility (default-deny)', () => {
    expect(isPublic(undefined)).toBe(false);
    expect(isPublic({} as { private: boolean })).toBe(false);
    expect(isPublic(null)).toBe(false);
  });
});

describe('filterPublic — adversarial', () => {
  type Item = { id: number; repo?: { private?: boolean; full_name?: string } };
  const items: Item[] = [
    { id: 1, repo: { private: false, full_name: 'o/pub' } },
    { id: 2, repo: { private: true, full_name: 'o/secret' } }, // must never pass
    { id: 3, repo: {} }, // unknown → drop
    { id: 4 }, // no repo → drop
  ];

  it('keeps only strictly-public items', () => {
    const kept = filterPublic(items, (i) => i.repo);
    expect(kept.map((i) => i.id)).toEqual([1]);
  });

  it('a private repo dressed with public-looking fields is still dropped', () => {
    const sneaky = [{ id: 9, repo: { private: true, full_name: 'o/pub-looking' } }];
    expect(filterPublic(sneaky, (i) => i.repo)).toEqual([]);
  });
});

describe('reposToPurge — visibility flip', () => {
  it('returns repos that are now private or gone', () => {
    const tracked = new Map<string, { private: boolean } | 'gone'>([
      ['o/stillpub', { private: false }],
      ['o/flipped', { private: true }],
      ['o/deleted', 'gone'],
    ]);
    expect(reposToPurge(tracked).sort()).toEqual(['o/deleted', 'o/flipped']);
  });
  it('empty when all still public', () => {
    const tracked = new Map<string, { private: boolean } | 'gone'>([
      ['o/a', { private: false }],
      ['o/b', { private: false }],
    ]);
    expect(reposToPurge(tracked)).toEqual([]);
  });
});
