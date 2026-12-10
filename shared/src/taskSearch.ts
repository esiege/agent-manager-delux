// Searching tasks. A search is words, each to be found somewhere in a task's text (its key, title,
// sprint or group, note and description), in any order; case and accents don't count, and words in
// quotes stay together ("epic store"). A word matches from the start of a word: "epic" finds
// "Epic's" and "epics", not "edgepicked"; "1870" finds "T-1870". The Tasks tab matches the
// summaries it has; descriptions are searched by the API (GET /api/v1/tasks/search), every
// project's at once.

export const TASK_SEARCH_LIMITS = {
  queryLength: 200,
  /** Words of a search that count; the rest are left out. */
  words: 12,
  /** Hits a search returns, those in titles first. */
  hits: 300,
  /** Characters of description shown round the first word found. */
  snippet: 160,
} as const;

/** Text without accents ("Café" is "Cafe"); its case kept. */
const stripAccents = (text: string): string => text.normalize('NFKD').replace(/[\u0300-\u036f]/g, '');

/** Text as searches compare it: lower case, without accents ("Café" is "cafe"). */
export const foldText = (text: string): string => stripAccents(text).toLowerCase();

/** A search's words, folded: each word, or a phrase in quotes. None for a blank search. */
export function searchWords(q: string): string[] {
  const words: string[] = [];
  for (const m of foldText(q.slice(0, TASK_SEARCH_LIMITS.queryLength)).matchAll(/"([^"]*)"?|(\S+)/g)) {
    const w = (m[1] ?? m[2] ?? '').trim().replace(/\s+/g, ' ');
    if (w && !words.includes(w)) words.push(w);
  }
  return words.slice(0, TASK_SEARCH_LIMITS.words);
}

/** A text ready to search: folded, and as it was (accents off) to tell where its words start. */
export interface SearchText {
  folded: string;
  plain: string;
}

/** A text to search, its spaces made one. */
export function searchText(text: string): SearchText {
  const plain = stripAccents(text.replace(/\s+/g, ' '));
  const folded = plain.toLowerCase();
  // Lower case can change a length (rarely): then words start where the folded text says.
  return { folded, plain: plain.length === folded.length ? plain : folded };
}

const LETTER = /\p{L}/u;
const ALNUM = /[\p{L}\p{N}]/u;
const LOWER = /\p{Ll}/u;
const UPPER = /\p{Lu}/u;

/** Whether a word starts at `i`: after a space or a mark, in camelCase ("AnalyzeVision"), or where letters turn to digits ("G17"). */
function startsWord(plain: string, i: number): boolean {
  if (i === 0) return true;
  const a = plain[i - 1]!;
  const b = plain[i]!;
  if (!ALNUM.test(a)) return true;
  if (LOWER.test(a) && UPPER.test(b)) return true;
  return ALNUM.test(b) && LETTER.test(a) !== LETTER.test(b);
}

/** Where a text has a word (folded), from the start of one of its words: -1 when it hasn't. */
export function findWord(text: SearchText, word: string): number {
  for (let i = text.folded.indexOf(word); i >= 0; i = text.folded.indexOf(word, i + 1)) {
    if (startsWord(text.plain, i)) return i;
  }
  return -1;
}

/** Whether a text has every word. */
export function hasWords(text: string | SearchText, words: readonly string[]): boolean {
  if (!words.length) return true;
  const t = typeof text === 'string' ? searchText(text) : text;
  return words.every((w) => findWord(t, w) >= 0);
}

/** A task's own short fields, as a search reads them. */
export const taskSearchText = (t: { key: string; title: string; group?: string | null; note?: string | null }): string =>
  `${t.key} ${t.title} ${t.group ?? ''} ${t.note ?? ''}`;

/**
 * The part of a description round the first of the words it has, on one line: "…the Epic sandbox
 * answered…". Null when it has none of them.
 */
export function searchSnippet(body: string | null | undefined, words: readonly string[], size: number = TASK_SEARCH_LIMITS.snippet): string | null {
  if (!body || !words.length) return null;
  const flat = body.replace(/\s+/g, ' ').trim();
  const text = searchText(flat);
  // Taking accents off can change the length (a ligature becomes two letters): then the place is near, not exact.
  const scale = text.folded.length ? flat.length / text.folded.length : 1;
  let at = -1;
  let len = 0;
  for (const w of words) {
    const i = findWord(text, w);
    if (i >= 0 && (at < 0 || i < at)) {
      at = i;
      len = w.length;
    }
  }
  if (at < 0) return null;
  const start = Math.round(at * scale);
  const before = Math.max(0, Math.round((size - len) / 3));
  let from = Math.max(0, start - before);
  let to = Math.min(flat.length, from + size);
  from = Math.max(0, to - size);
  // Whole words at the ends.
  if (from > 0) from = flat.indexOf(' ', from) + 1 || from;
  if (to < flat.length) to = flat.lastIndexOf(' ', to) > from ? flat.lastIndexOf(' ', to) : to;
  return `${from > 0 ? '…' : ''}${flat.slice(from, to).trim()}${to < flat.length ? '…' : ''}`;
}

/** Where a search found a task: in its key, title, sprint or note, or only with its description. */
export type TaskSearchPlace = 'title' | 'description';

export interface TaskSearchHit {
  id: string;
  project: string;
  key: string;
  in: TaskSearchPlace;
  /** For one found with its description: the part round the first word. */
  snippet: string | null;
}

/** GET /api/v1/tasks/search?q=...[&project=...]: titles first, then descriptions; each the latest added first. */
export interface TaskSearchResponse {
  q: string;
  /** The words searched for, folded. */
  words: string[];
  hits: TaskSearchHit[];
  /** More matched than TASK_SEARCH_LIMITS.hits. */
  truncated: boolean;
}
