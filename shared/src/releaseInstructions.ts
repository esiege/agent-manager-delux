// A game's release instructions: Markdown files the person writes on the Releases tab, one for each
// kind of release (Local, Steam friends test), and one for every release. What to hide, what to turn
// on, what to add. Agents get them from `agentctl release plan`, which they run before they ship.

export const RELEASE_INSTRUCTIONS = { files: 12, length: 20_000, name: 60 } as const;
/** The file that goes for all of a game's releases. */
export const EVERY_RELEASE = 'Every release';

export interface ReleaseInstructionFile {
  /** The release it's for, as the person calls it. */
  name: string;
  text: string;
  /** Goes up with each save, so an agent can say which it followed. */
  rev: number;
  updatedAt: string;
  updatedBy: string;
}

/** GET /api/v1/releases/instructions?game=, as the owner or with a key. */
export interface ReleaseInstructionsResponse {
  game: string;
  files: ReleaseInstructionFile[];
}

/** POST /api/v1/releases/instructions, as the owner. Empty text removes the file. */
export interface ReleaseInstructionInput {
  game: string;
  name: string;
  text: string;
  /** The revision it was written from (0: a new file): refused if the file changed since. */
  baseRev: number;
}

const fold = (s: string) => s.trim().toLowerCase();
export const sameRelease = (a: string, b: string): boolean => fold(a) === fold(b);

/** What goes for one kind of release: every release's file, then its own. With no name, all of them. */
export const instructionsFor = (files: readonly ReleaseInstructionFile[], name: string | null): ReleaseInstructionFile[] =>
  files
    .filter((f) => !name || sameRelease(f.name, EVERY_RELEASE) || sameRelease(f.name, name))
    .sort((a, b) => Number(sameRelease(b.name, EVERY_RELEASE)) - Number(sameRelease(a.name, EVERY_RELEASE)) || a.name.localeCompare(b.name));

export const RELEASE_INSTRUCTIONS_TEMPLATE = `## Hide
- 

## Turn on
- 

## Add
- 

## Check before it ships
- 
`;
