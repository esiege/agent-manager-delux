import { withoutMoney, type LoopReview } from '@agent-manager-delux/shared';

export interface WaitingSuggestion {
  key: string;
  /** About 5 words. */
  short: string;
  text: string;
  saves: string | null;
}

const WORDS = 5;
/** Words a cut line shouldn't end on. */
const DANGLING = /^(a|an|the|and|or|of|to|in|on|at|by|for|from|with|when|which|that|so|its|it|is|are|as|if|only|into|before|after|than)$/i;

/** A suggestion's text cut to its first few words, for one whose review gave it no title. */
export function shortText(text: string): string {
  const words = text.replace(/[`*]/g, '').trim().split(/\s+/);
  // Its first clause, when that's short enough to stand alone.
  const end = words.findIndex((w) => /[.:;,!?]$/.test(w));
  if (end >= 2 && end < WORDS) return words.slice(0, end + 1).join(' ').replace(/[.:;,!?]+$/, '');
  if (words.length <= WORDS) return words.join(' ').replace(/[.:;,]+$/, '');
  const kept = words.slice(0, WORDS);
  while (kept.length > 2 && DANGLING.test(kept[kept.length - 1]!)) kept.pop();
  return `${kept.join(' ').replace(/[.:;,]+$/, '')}…`;
}

/** The suggestions Approve all would ask for: neither asked for nor skipped yet, in the order the agent gets them (oldest review first). */
export function waitingSuggestions(reviews: readonly LoopReview[]): WaitingSuggestion[] {
  return [...reviews]
    .sort((a, b) => a.askedAt.localeCompare(b.askedAt))
    .flatMap((r) =>
      (r.answer?.suggestions ?? []).flatMap((s, i) => {
        if (s.state) return [];
        const text = withoutMoney(s.text).replace(/\s+/g, ' ').trim();
        return [{ key: `${r.id}:${i}`, short: withoutMoney(s.title ?? '').trim() || shortText(text), text, saves: s.saves ? withoutMoney(s.saves).replace(/^saves\s+/i, '').trim() || null : null }];
      }),
    );
}
