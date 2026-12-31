// The Artifacts tab: every Claude artifact (a page published on claude.ai: a guide, a mockup, a
// report, a doc) made for the projects. agentctl finds the publishes in the sessions' transcripts;
// links in releases and feedback requests bring in the ones no transcript here still has.

import type { Feedback, FeedbackStatus } from './contract';
import { maskSecrets } from './mask';
import type { TaskSummary } from './tasks';

export const ARTIFACT_LIMITS = {
  title: 200,
  description: 500,
  url: 400,
  /** Artifacts one report carries. */
  perReport: 50,
  /** Artifacts one POST /artifacts carries: a PC's old transcripts can hold many. */
  perPost: 200,
  /** Publishes remembered per artifact: past this the oldest go, and the count stops. */
  publishes: 200,
  /** Releases and feedback requests looked through for links. */
  linked: 1000,
} as const;

const ARTIFACT_URL = /https:\/\/claude\.ai\/(?:[\w-]+\/){0,3}artifacts?\/([A-Za-z0-9_-]{6,64})(?![A-Za-z0-9_-])/;

/** What tells one artifact from another in its link: the last part of its path. Null when it isn't an artifact's. */
export function artifactKey(url: string): string | null {
  const m = ARTIFACT_URL.exec(url);
  return m && m.index === 0 ? m[1]! : null;
}

/** The artifact links in a text, each once, without what follows the artifact's id. */
export function artifactLinks(text: string | null | undefined): string[] {
  if (!text) return [];
  return [...new Set([...text.matchAll(new RegExp(ARTIFACT_URL, 'g'))].map((m) => m[0]))];
}

/** One publish (or delete) of an artifact, as agentctl read it. */
export interface ArtifactInput {
  /** Missing only when it was deleted: then the slug says which. */
  url?: string;
  /** claude.ai's own id for it; its link can carry another. */
  slug?: string;
  title?: string;
  description?: string;
  /** This publish's version id. Sending the same one again counts once. */
  version?: string;
  deleted?: boolean;
  at: string;
}

export interface Artifact {
  id: string;
  url: string;
  /** Every id it goes by in links: its slug, and the short one. */
  keys: string[];
  title: string | null;
  description: string | null;
  project: string | null;
  /** The owner picked its project: nothing an agent sends changes it. */
  projectByOwner?: boolean;
  machine: string | null;
  /** The session that first published it. */
  agentId: string | null;
  agentName: string | null;
  loop: string | null;
  /** Each publish's version id, or its time. */
  publishes: string[];
  createdAt: string;
  updatedAt: string;
  /** The owner took it off the list. Publishing it again doesn't bring it back. */
  hiddenAt?: string | null;
  /** An agent deleted it on claude.ai. */
  deletedAt?: string | null;
}

/** Where else in Agent Manager Delux an artifact is linked. */
export interface ArtifactMention {
  kind: 'release' | 'feedback';
  id: string;
  label: string;
  at: string;
  status?: FeedbackStatus;
}

export interface ArtifactRow extends Artifact {
  mentions: ArtifactMention[];
}

/** GET /api/v1/artifacts, as the owner or with a key: the latest published first, hidden and deleted ones too. */
export interface ArtifactsResponse {
  now: string;
  artifacts: ArtifactRow[];
  /** For the owner: the comments on artifacts, oldest first, done or not, with the tasks they became as they are now. */
  comments?: Feedback[];
  tasks?: TaskSummary[];
}

/** POST /api/v1/artifacts/comments, as the owner: comments on an artifact. Each goes to the agent that made it, and becomes a task. */
export interface ArtifactCommentsInput {
  url: string;
  notes: string[];
  /** True keeps each open so its pictures can be attached first, as for a release's notes (ReleaseNotesInput). */
  draft?: boolean;
}

/** POST /api/v1/artifacts/edit, as the owner: what the list says about an artifact. Its page on claude.ai isn't touched. */
export interface ArtifactEdit {
  url: string;
  hidden?: boolean;
  project?: string;
}

/** POST /api/v1/artifacts, with a key: publishes found in old transcripts, or one an agent names. */
export interface ArtifactsPost {
  machine: string;
  artifacts: (ArtifactInput & {
    agentId?: string;
    project?: string | null;
    /** The project was read from the repo or named, not guessed: it wins over the session's. */
    projectKnown?: boolean;
    /** Added by hand: not a publish of one that's listed already. */
    added?: boolean;
  })[];
}

const cut = (v: unknown, max: number): string | undefined => {
  if (typeof v !== 'string') return undefined;
  const t = v.replace(/\s+/g, ' ').trim();
  return t ? maskSecrets(t).slice(0, max) : undefined;
};

const id = (v: unknown): string | undefined => (typeof v === 'string' && /^[A-Za-z0-9_-]{6,64}$/.test(v) ? v : undefined);

/** One artifact from untrusted input, or null when it names none. `now` caps its time and stands in for a missing one. */
export function readArtifact(raw: unknown, now: string): ArtifactInput | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const url = typeof r.url === 'string' && r.url.length <= ARTIFACT_LIMITS.url ? artifactLinks(r.url)[0] : undefined;
  const slug = id(r.slug);
  const deleted = r.deleted === true;
  if (!url && !(deleted && slug)) return null;
  const at = typeof r.at === 'string' && Number.isFinite(Date.parse(r.at)) ? new Date(r.at).toISOString() : now;
  const title = cut(r.title, ARTIFACT_LIMITS.title);
  const description = cut(r.description, ARTIFACT_LIMITS.description);
  const version = typeof r.version === 'string' && /^[\w.:-]{1,80}$/.test(r.version) ? r.version : undefined;
  return {
    ...(url ? { url } : {}),
    ...(slug ? { slug } : {}),
    ...(title ? { title } : {}),
    ...(description ? { description } : {}),
    ...(version ? { version } : {}),
    ...(deleted ? { deleted } : {}),
    at: at > now ? now : at,
  };
}

export function readArtifacts(raw: unknown, warnings: string[], now: string): ArtifactInput[] {
  if (!Array.isArray(raw)) {
    warnings.push('artifacts must be an array; it was ignored');
    return [];
  }
  return raw.slice(0, ARTIFACT_LIMITS.perReport).flatMap((a) => readArtifact(a, now) ?? []);
}
