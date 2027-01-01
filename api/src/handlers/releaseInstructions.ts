// The person's instruction files for a game's releases (shared/src/releaseInstructions.ts). Only the
// owner writes them; agents read them, here and in the release plan.

import {
  LIMITS,
  RELEASE_INSTRUCTIONS,
  maskSecrets,
  sameRelease,
  type ReleaseInstructionFile,
  type ReleaseInstructionsResponse,
} from '@agent-manager-delux/shared';
import { requireOwnerOrKey, requireOwnerWrite } from '../auth';
import { HttpError, ok, readJson, type Ctx, type Handler } from '../http';
import { gameIn } from './storeReleases';

/** A game's name can hold what a document's can't. */
const docOf = (game: string) => `instructions-${Buffer.from(game.trim().toLowerCase()).toString('base64url')}`;
export const releaseInstructionsOf = async (ctx: Ctx, game: string): Promise<ReleaseInstructionFile[]> =>
  (await ctx.store.getSteamDoc<ReleaseInstructionFile[]>(docOf(game))) ?? [];

export const listReleaseInstructions: Handler = async (req, ctx) => {
  await requireOwnerOrKey(req, ctx);
  const game = new URL(req.url).searchParams.get('game')?.trim() ?? '';
  if (!game || game.length > LIMITS.idLength) throw new HttpError(400, 'game is required');
  return ok({ game, files: await releaseInstructionsOf(ctx, game) } satisfies ReleaseInstructionsResponse);
};

export const saveReleaseInstruction: Handler = async (req, ctx) => {
  const owner = requireOwnerWrite(req, ctx);
  const raw = readJson(req, 128 * 1024) as Record<string, unknown> | null;
  const game = gameIn(raw);
  const name = typeof raw!.name === 'string' ? raw!.name.trim().replace(/\s+/g, ' ') : '';
  if (!name || name.length > RELEASE_INSTRUCTIONS.name) throw new HttpError(400, `Name the release it's for, in up to ${RELEASE_INSTRUCTIONS.name} characters`);
  if (typeof raw!.text !== 'string') throw new HttpError(400, 'text is required: the instructions, or "" to remove them');
  const text = raw!.text.trim();
  if (text.length > RELEASE_INSTRUCTIONS.length) throw new HttpError(400, `The instructions are longer than ${RELEASE_INSTRUCTIONS.length} characters`);
  // Every agent that plans a release reads these.
  if (maskSecrets(text) !== text) throw new HttpError(400, 'These seem to hold a key or password. Take it out: every agent reads them');
  const files = await releaseInstructionsOf(ctx, game);
  const before = files.find((f) => sameRelease(f.name, name)) ?? null;
  if ((before?.rev ?? 0) !== raw!.baseRev)
    throw new HttpError(409, `${name}'s instructions changed since you opened them: copy your text, then open them again`);
  const others = files.filter((f) => f !== before);
  if (text && !before && files.length >= RELEASE_INSTRUCTIONS.files)
    throw new HttpError(400, `A game can have ${RELEASE_INSTRUCTIONS.files} instruction files`);
  const next = text
    ? [...others, { name: before?.name ?? name, text, rev: (before?.rev ?? 0) + 1, updatedAt: ctx.now().toISOString(), updatedBy: owner.login }]
    : others;
  await ctx.store.putSteamDoc(docOf(game), next);
  return ok({ game, files: next } satisfies ReleaseInstructionsResponse);
};
