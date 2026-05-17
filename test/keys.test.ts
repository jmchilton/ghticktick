import { describe, it, expect } from 'vitest';
import { buildThreadKey, buildReadableRef, buildCiThreadKey } from '../src/domain/keys.js';

describe('buildThreadKey', () => {
  it('returns the trimmed node_id', () => {
    expect(buildThreadKey('  I_kwDOABCD  ')).toBe('I_kwDOABCD');
  });
  it('throws on empty', () => {
    expect(() => buildThreadKey('   ')).toThrow(/non-empty/);
  });
});

describe('buildReadableRef', () => {
  it('formats owner/repo#number:type', () => {
    expect(
      buildReadableRef({ owner: 'galaxyproject', repo: 'galaxy', number: 42, type: 'pr' }),
    ).toBe('galaxyproject/galaxy#42:pr');
  });
  it('rejects non-positive / non-integer numbers', () => {
    expect(() => buildReadableRef({ owner: 'a', repo: 'b', number: 0, type: 'issue' })).toThrow();
    expect(() => buildReadableRef({ owner: 'a', repo: 'b', number: 1.5, type: 'issue' })).toThrow();
  });
  it('rejects empty owner/repo', () => {
    expect(() => buildReadableRef({ owner: '', repo: 'b', number: 1, type: 'issue' })).toThrow();
  });
});

describe('buildCiThreadKey', () => {
  it('formats ci:<repo>@<sha> and is deterministic', () => {
    const k1 = buildCiThreadKey('galaxyproject/galaxy', 'abc123');
    const k2 = buildCiThreadKey('galaxyproject/galaxy', 'abc123');
    expect(k1).toBe('ci:galaxyproject/galaxy@abc123');
    expect(k1).toBe(k2);
  });
  it('throws on empty parts', () => {
    expect(() => buildCiThreadKey('', 'sha')).toThrow();
    expect(() => buildCiThreadKey('repo', '')).toThrow();
  });
});
