// How many uploads YouTube's day has had, and whether it said "no more today". YouTube allows about
// 100 a day per Google Cloud project, from midnight to midnight Pacific time.

import { nextYoutubeDay, youtubeDay } from '@agent-manager-delux/shared';
import type { Ctx } from '../http';

interface Day {
  day: string;
  count: number;
  /** YouTube refused more: none before this. */
  until: string | null;
  why: string | null;
}

export async function readDay(ctx: Ctx): Promise<Day> {
  const now = ctx.now();
  const day = youtubeDay(now);
  const saved = await ctx.store.getYouTubeDoc<Day>('day');
  const until = saved?.until && saved.until > now.toISOString() ? saved.until : null;
  return { day, count: saved?.day === day ? saved.count : 0, until, why: until ? saved!.why : null };
}

export async function countUpload(ctx: Ctx): Promise<void> {
  const d = await readDay(ctx);
  await ctx.store.putYouTubeDoc('day', { ...d, count: d.count + 1 });
}

export async function stopForToday(ctx: Ctx, why: string): Promise<void> {
  await ctx.store.putYouTubeDoc('day', { ...(await readDay(ctx)), until: nextYoutubeDay(ctx.now()).toISOString(), why });
}
