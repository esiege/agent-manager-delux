// What Steam and Epic releases share: a game's own releases, and recording the one players got.

import { changesBetween, LIMITS, stagingReleases, type Release } from '@agent-manager-delux/shared';
import { HttpError, type Ctx } from '../http';
import { releaseId } from './releases';

const MAX_RELEASES = 500;

export const releasesOf = async (ctx: Ctx, game: string): Promise<Release[]> => stagingReleases(await ctx.store.listReleases(MAX_RELEASES), game);

export function gameIn(raw: Record<string, unknown> | null): string {
  const game = typeof raw?.game === 'string' ? raw.game.trim() : '';
  if (!game || game.length > LIMITS.idLength) throw new HttpError(400, 'game is required: the project, as its releases name it');
  return game;
}

/** Records the release players got in a store: `shipped` again, as a product of its own, with the notes since `before`. */
export async function putProduction(
  ctx: Ctx,
  own: readonly Release[],
  shipped: Release,
  before: Release | null,
  as: { product: string; url: string; comment: string },
): Promise<void> {
  const at = ctx.now().toISOString();
  const id = releaseId(shipped.project, shipped.agentName, shipped.version, as.product);
  await ctx.store.putRelease({
    ...shipped,
    id,
    ...as,
    type: 'game',
    links: [],
    notes: changesBetween(own, before, shipped, LIMITS.releaseNotesLength).notes,
    // Its pictures are stored under the first release's id.
    screenshots: [],
    releasedAt: at,
    createdAt: (await ctx.store.getRelease(id))?.createdAt ?? at,
    updatedAt: at,
  });
}
