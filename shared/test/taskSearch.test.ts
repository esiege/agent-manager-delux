import { describe, expect, it } from 'vitest';
import { hasWords, searchSnippet, searchWords } from '../src/taskSearch';

describe('searchWords', () => {
  it('folds case and accents, keeps quoted phrases whole and drops repeats', () => {
    expect(searchWords('  Épic  STORE epic ')).toEqual(['epic', 'store']);
    expect(searchWords('"Epic Online"  sandbox "unclosed phrase')).toEqual(['epic online', 'sandbox', 'unclosed phrase']);
    expect(searchWords('""  ')).toEqual([]);
  });
});

describe('hasWords', () => {
  it('wants every word, anywhere, across lines', () => {
    expect(hasWords('T-1870 Online:\nEpic   Online Services', ['online', 'epic online', '1870'])).toBe(true);
    expect(hasWords('Café racer', ['cafe'])).toBe(true);
    expect(hasWords('Snow on the roofs', ['snow', 'rain'])).toBe(false);
    expect(hasWords('anything', [])).toBe(true);
  });

  it('matches from the start of a word only', () => {
    expect(hasWords("Epic's sandbox, the epics", ['epic'])).toBe(true);
    expect(hasWords('edgepicked notes', ['epic'])).toBe(false);
    expect(hasWords('Promo videos', ['eos'])).toBe(false);
    expect(hasWords('T-1870 (EOS)', ['eos', '1870'])).toBe(true);
    expect(hasWords('c++ and a.b', ['c++', 'a.b'])).toBe(true);
    // camelCase and letters to digits start words too.
    expect(hasWords('AnalyzeVision in one call', ['vision'])).toBe(true);
    expect(hasWords('gfx G17 view distance', ['17'])).toBe(true);
    expect(hasWords('analyzevision', ['vision'])).toBe(false);
  });
});

describe('searchSnippet', () => {
  it('shows the part round the first word found, in whole words, marked where it was cut', () => {
    const body = `${'Before. '.repeat(30)}Use the Epic sandbox called Live and its four ids.${' After.'.repeat(30)}`;
    const s = searchSnippet(body, ['sandbox', 'epic'], 60)!;
    expect(s.startsWith('…')).toBe(true);
    expect(s.endsWith('…')).toBe(true);
    expect(s).toContain('Epic sandbox');
    expect(s.length).toBeLessThanOrEqual(62);
    expect(searchSnippet('Short and epic.', ['epic'])).toBe('Short and epic.');
    expect(searchSnippet('Nothing here', ['epic'])).toBeNull();
  });
});
