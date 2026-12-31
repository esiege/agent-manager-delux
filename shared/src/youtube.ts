// Publishing a video on the Assets tab to the owner's YouTube channel. The owner connects a channel
// in Settings (with the same Google client as Drive), then uploads from a video's menu. The page
// asks the API to send one part after another until the video is whole. Only the owner can: agents'
// keys can't publish.

import type { Asset } from './assets';

export const YOUTUBE_PRIVACIES = ['private', 'unlisted', 'public'] as const;
export type YouTubePrivacy = (typeof YOUTUBE_PRIVACIES)[number];
export const YOUTUBE_PRIVACY_LABEL: Record<YouTubePrivacy, string> = { private: 'Private', unlisted: 'Unlisted', public: 'Public' };

/** YouTube's own limits, plus how long an unverified account's videos may be. */
export const YOUTUBE_LIMITS = { titleLength: 100, descriptionBytes: 5000, tagsLength: 500, unverifiedSeconds: 15 * 60 } as const;

/** A video made from an asset. */
export interface AssetYouTubeVideo {
  videoId: string;
  title: string;
  /** As YouTube answered, which may be stricter than what was asked for. */
  privacy: YouTubePrivacy;
  channel: string;
  /** The asset's version that was uploaded. */
  version: number;
  by: string;
  at: string;
  /** When its upload started: tells a page whose last answer got lost that it's done. */
  startedAt: string;
}

/** An upload to YouTube under way. */
export interface AssetYouTubeUpload {
  title: string;
  privacy: YouTubePrivacy;
  channel: string;
  version: number;
  bytes: number;
  sent: number;
  by: string;
  startedAt: string;
}

/** GET /api/v1/assets/youtube */
export interface YouTubeView {
  /** The Google client (shared with Drive) is saved. */
  clientReady: boolean;
  connected: boolean;
  channel: { id: string; title: string } | null;
  email: string | null;
  connectedAt: string | null;
  /** The sign-in may also make playlists and add videos to them. */
  playlists: boolean;
  /** The last thing YouTube refused about the sign-in. */
  error: string | null;
}

/** What the owner fills in for a video. */
export interface YouTubeDetails {
  title: string;
  description: string;
  tags: string[];
  privacy: YouTubePrivacy;
  /** YouTube requires an answer for every video (COPPA). */
  madeForKids: boolean;
  /** Realistic content made or changed with AI. */
  syntheticMedia: boolean;
}

/** POST /api/v1/assets/youtube/upload: starts it. Then POST .../part until `done`. */
export interface YouTubeUploadInput extends YouTubeDetails {
  id: string;
}

/** POST /api/v1/assets/youtube/part and .../stop: which upload. */
export interface YouTubeUploadRef {
  id: string;
  startedAt: string;
}

export interface YouTubeUploadResponse {
  asset: Asset;
  done: boolean;
}

export const youtubeUrl = (videoId: string) => `https://youtu.be/${videoId}`;
export const youtubeStudioUrl = (videoId: string) => `https://studio.youtube.com/video/${videoId}/edit`;

/** The length YouTube counts for tags: commas between them, and quotes around one with a space. */
export function youtubeTagsLength(tags: readonly string[]): number {
  return tags.reduce((n, t) => n + t.length + (/\s/.test(t) ? 2 : 0), Math.max(0, tags.length - 1));
}

/** What's wrong with the details, in a sentence, or null. */
export function checkYouTubeDetails(d: YouTubeDetails): string | null {
  if (!d.title.trim()) return 'Give the video a title';
  if (d.title.trim().length > YOUTUBE_LIMITS.titleLength) return `The title is longer than ${YOUTUBE_LIMITS.titleLength} characters`;
  if (new TextEncoder().encode(d.description).length > YOUTUBE_LIMITS.descriptionBytes)
    return `The description is longer than ${YOUTUBE_LIMITS.descriptionBytes} characters`;
  if (youtubeTagsLength(d.tags) > YOUTUBE_LIMITS.tagsLength) return `The tags are longer than ${YOUTUBE_LIMITS.tagsLength} characters together`;
  if ([d.title, d.description, ...d.tags].some((t) => /[<>]/.test(t))) return "YouTube doesn't allow < or > in the title, description or tags";
  if (!YOUTUBE_PRIVACIES.includes(d.privacy)) return `privacy must be one of ${YOUTUBE_PRIVACIES.join(', ')}`;
  return null;
}
