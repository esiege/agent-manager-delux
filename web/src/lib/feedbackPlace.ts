// Where a request sits on the Feedback tab. One you reopen stays where it was, so you can change your
// answer right there; it moves to Waiting on you once the list is sorted again (another tab, filter or sort).

import { FEEDBACK_DONE_STATUSES, type Feedback } from '@agent-manager-delux/shared';

export type FeedbackSection = 'waiting' | 'progress' | 'done';

/** The section a request's status puts it in. One whose agent had picked it up and is stopped on a prompt (`blocked`) waits on you. */
export function statusSection(f: Pick<Feedback, 'status'>, blocked = false): FeedbackSection {
  if (f.status === 'open' || blocked) return 'waiting';
  return FEEDBACK_DONE_STATUSES.includes(f.status) ? 'done' : 'progress';
}

/** The section it shows in: one reopened here (`reopened`: id to the section it was in) stays there while it's open. */
export function shownSection(f: Pick<Feedback, 'id' | 'status'>, reopened: ReadonlyMap<string, FeedbackSection>, blocked = false): FeedbackSection {
  return (f.status === 'open' && reopened.get(f.id)) || statusSection(f, blocked);
}

/** The list with what your own actions returned, until a load catches up with them. */
export function withLatest<T extends Pick<Feedback, 'id' | 'updatedAt'>>(list: readonly T[], latest: ReadonlyMap<string, T>): T[] {
  return list.map((f) => {
    const mine = latest.get(f.id);
    return mine && mine.updatedAt > f.updatedAt ? mine : f;
  });
}
