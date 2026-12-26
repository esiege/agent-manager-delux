import { withoutMoney, type LoopReview } from '@agent-manager-delux/shared';

export interface WaitingSuggestion {
  key: string;
  text: string;
  saves: string | null;
}

/** The suggestions Approve all would ask for: neither asked for nor skipped yet, in the order the agent gets them (oldest review first). */
export function waitingSuggestions(reviews: readonly LoopReview[]): WaitingSuggestion[] {
  return [...reviews]
    .sort((a, b) => a.askedAt.localeCompare(b.askedAt))
    .flatMap((r) =>
      (r.answer?.suggestions ?? []).flatMap((s, i) =>
        s.state ? [] : [{ key: `${r.id}:${i}`, text: withoutMoney(s.text).replace(/\s+/g, ' ').trim(), saves: s.saves ? withoutMoney(s.saves).replace(/^saves\s+/i, '').trim() || null : null }],
      ),
    );
}
