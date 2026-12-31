// The Assets tab: music, sound effects, pictures and videos kept for a game project, each in a
// category the person names (Music, SFX, Promo...). The files live in the manager's own storage
// (Azure), or in a Google Drive folder the person connects in Settings, where each subfolder is a
// category and files they drop in there show up too. Either way they're kept until deleted,
// unlike feedback files, which go 90 days after their request's last change.

export type AssetKind = 'audio' | 'video' | 'image' | 'other';

export const ASSET_KINDS: readonly AssetKind[] = ['audio', 'video', 'image', 'other'];

export const ASSET_KIND_LABEL: Record<AssetKind, string> = {
  audio: 'Audio',
  video: 'Videos',
  image: 'Pictures',
  other: 'Other files',
};

export const ASSET_LIMITS = {
  /** One file: 2 GB, sent in parts. */
  bytes: 2 * 1024 * 1024 * 1024,
  /** One part of an upload. Below the hosting's request cap, with room to spare. */
  partBytes: 8 * 1024 * 1024,
  nameLength: 200,
  categoryLength: 60,
  notesLength: 2000,
  tags: 12,
  tagLength: 40,
  projectLength: 120,
  /** Assets the manager holds in all. */
  count: 20_000,
} as const;

/** Where an asset came from: sent up, or kept from a feedback request's file. */
export type AssetSource =
  | { type: 'upload' }
  | { type: 'feedback'; feedbackId: string; mediaId: string; title: string }
  /** Put in the Drive folder by the person, outside the manager. */
  | { type: 'drive' };

/** Where an asset's file is: the manager's own storage, or the connected Google Drive folder. */
export type AssetStorage = 'manager' | 'drive';

export const ASSET_STORAGE_LABEL: Record<AssetStorage, string> = {
  manager: "Manager storage (Azure)",
  drive: 'Google Drive',
};

export interface Asset {
  id: string;
  /** The game project it's for, or null for any. */
  project: string | null;
  /** What it's called on the tab; the file's name to start with. */
  name: string;
  /** The file's own name, as it was added. Downloads are named by `assetDownloadName`. */
  fileName: string;
  kind: AssetKind;
  contentType: string;
  bytes: number;
  /** Any name: Music, Sound effects, Promo videos... */
  category: string;
  tags: string[];
  notes: string;
  source: AssetSource;
  /** "uploading" until every part has arrived. */
  status: 'uploading' | 'ready';
  /** Length in seconds, for audio and video, as the browser measured it. */
  duration?: number;
  /** Where the file is; left out on assets from before Drive, which are in the manager's storage. */
  storage?: AssetStorage;
  /** The file's id in Google Drive, when it's there. */
  driveFileId?: string;
  /** A move to the other storage under way, a part at a time (POST /assets/move). */
  moving?: {
    to: AssetStorage;
    sent: number;
    /** The earlier version whose file is moving; left out: the current file. */
    version?: number;
  };
  /** An upload to YouTube under way (youtube.ts). */
  youtubeUpload?: import('./youtube').AssetYouTubeUpload;
  /** The YouTube videos made from it, newest first. */
  youtube?: import('./youtube').AssetYouTubeVideo[];
  /** The owner's login or the key's name. */
  by: string;
  createdAt: string;
  updatedAt: string;
  /** The current file's version: 1 at first, one more each time a file replaces it. */
  version?: number;
  /** When and by whom the current file was added; left out: createdAt and by. */
  versionAt?: string;
  versionBy?: string;
  /** Earlier versions of the file, newest first, to look at or restore. */
  history?: AssetVersion[];
  /** On an upload under way only: the asset this file will become the new version of. */
  replaces?: string;
}

/**
 * An earlier file of an asset. A file added with the same name in the same folder (or with
 * `replaces`) becomes the asset's new version; the one it replaces is kept here. In Google Drive
 * those sit in a "Versions" folder inside the asset's folder.
 */
export interface AssetVersion {
  version: number;
  fileName: string;
  contentType: string;
  bytes: number;
  duration?: number;
  storage: AssetStorage;
  driveFileId?: string;
  /** Where the file is in the manager's storage (inside the API only). */
  fileKey?: string;
  by: string;
  /** When this version was added. */
  createdAt: string;
}

/** Versions kept per asset; the oldest goes when there would be more. */
export const ASSET_VERSIONS_KEPT = 20;

/** In Google Drive, the folder inside an asset's folder that holds its earlier versions. */
export const ASSET_VERSIONS_FOLDER = 'Versions';

/** POST /api/v1/assets/version: makes an earlier version current again, or deletes it. */
export interface AssetVersionInput {
  id: string;
  version: number;
  restore?: boolean;
  remove?: boolean;
}

export interface AssetsResponse {
  now: string;
  assets: Asset[];
  /** Where new files go: the manager's Azure storage, a folder (off Azure), Google Drive, or nowhere set up. */
  storage: 'azure' | 'folder' | 'drive' | null;
  /** The connected Drive folder, when there is one. */
  drive: { folderUrl: string; email: string | null; syncedAt: string | null; error: string | null } | null;
  /** Every folder (category) in every project, A to Z: the ones files are in, and empty ones kept. */
  folders: AssetFolder[];
  /** The projects, A to Z (Shared, for files of no project, isn't one of them). */
  projects: string[];
}

/** A folder (category) in a project; a null project is Shared, for files of no project. */
export interface AssetFolder {
  project: string | null;
  name: string;
}

/** In Google Drive, the folder that stands for Shared (files of no project). */
export const ASSET_SHARED_FOLDER = 'Shared';

/**
 * POST /api/v1/assets/folder: in `project` (null or left out: Shared), makes a folder (`{name}`),
 * renames one and moves its files along (`{name, renameTo}`), or deletes an empty one (`{name, remove: true}`).
 */
export interface AssetFolderInput {
  project?: string | null;
  name: string;
  renameTo?: string;
  remove?: boolean;
}

export interface AssetFolderResponse {
  folders: AssetFolder[];
  /** The folder's name as kept (a spelling already in use wins over a case-only difference). */
  name: string | null;
}

/** POST /api/v1/assets/project {name}: makes a project on the Assets tab (kept while it has no files). */
export interface AssetProjectResponse {
  projects: string[];
  /** The project's name as kept (a spelling already in use wins). */
  name: string;
}

/** The Assets storage settings as the page sees them: never the secret or the Drive token. */
export interface AssetStorageView {
  /** Where new files go. */
  use: AssetStorage;
  /** The manager's own storage is set up (BLOB_ACCOUNT, or a folder off Azure). */
  managerAvailable: boolean;
  drive: {
    clientId: string;
    hasSecret: boolean;
    connected: boolean;
    email: string | null;
    folderUrl: string | null;
    connectedAt: string | null;
    syncedAt: string | null;
    /** The last thing Drive refused, such as a revoked sign-in. */
    error: string | null;
    /** Room left in the Google account; null when Google doesn't say or sets no limit. */
    freeBytes: number | null;
  } | null;
  /** What to enter as the OAuth client's "Authorized redirect URI" in Google Cloud. */
  redirectUri: string;
  /** Assets whose file is in each storage. */
  counts: Record<AssetStorage, number>;
}

/** POST /api/v1/assets/storage: any of these. */
export interface AssetStorageInput {
  use?: AssetStorage;
  clientId?: string;
  /** Empty keeps the one saved. */
  clientSecret?: string;
  /** Forgets the Drive sign-in (the files stay in Drive). */
  disconnect?: boolean;
}

export interface AssetMoveResponse {
  asset: Asset;
  /** True once the file and its earlier versions are in the new storage and gone from the old one. */
  done: boolean;
}

/** The folder the manager keeps in the person's Drive; each subfolder in it is a category. */
export const DRIVE_FOLDER_NAME = 'Agent Manager Delux assets';

export interface AssetCreateInput {
  name?: string;
  fileName: string;
  contentType: string;
  bytes: number;
  category?: string;
  project?: string | null;
  tags?: string[];
  notes?: string;
  duration?: number;
  /**
   * The asset this file is a new version of. Left out, a file with the same name in the same
   * project and folder as one already there becomes that one's new version.
   */
  replaces?: string;
}

export interface AssetUpdateInput {
  id: string;
  name?: string;
  category?: string;
  project?: string | null;
  tags?: string[];
  notes?: string;
  duration?: number;
}

export interface AssetFromFeedbackInput {
  feedbackId: string;
  mediaId: string;
  category?: string;
  name?: string;
  project?: string | null;
}

export interface AssetWriteResponse {
  asset: Asset;
}

export function assetKind(contentType: string): AssetKind {
  const type = contentType.toLowerCase();
  if (type.startsWith('audio/')) return 'audio';
  if (type.startsWith('video/')) return 'video';
  if (type.startsWith('image/')) return 'image';
  return 'other';
}

/** Content types the browser can show itself; anything else (SVG and HTML among them) downloads. */
export function assetInline(contentType: string): boolean {
  const type = contentType.toLowerCase();
  return /^(audio|video)\//.test(type) || ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif', 'image/bmp'].includes(type);
}

const EXTENSION_TYPES: Record<string, string> = {
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  flac: 'audio/flac',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  opus: 'audio/opus',
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  mkv: 'video/x-matroska',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  bmp: 'image/bmp',
  svg: 'image/svg+xml',
  psd: 'image/vnd.adobe.photoshop',
};

/** A file's type from its name, for files the browser or agentctl gives no type. */
export function assetTypeFromName(fileName: string): string {
  const ext = /\.([A-Za-z0-9]+)$/.exec(fileName)?.[1]?.toLowerCase() ?? '';
  return EXTENSION_TYPES[ext] ?? 'application/octet-stream';
}

/**
 * The file name an asset downloads under: the name it has on the tab, with its file's extension,
 * and without the characters Windows or macOS refuse in a file name.
 */
export function assetDownloadName(asset: Pick<Asset, 'name' | 'fileName' | 'contentType'>): string {
  const type = asset.contentType.toLowerCase();
  const known = Object.keys(EXTENSION_TYPES).find((e) => EXTENSION_TYPES[e] === type);
  const ext = /\.[A-Za-z0-9]+$/.exec(asset.fileName)?.[0] ?? (known ? `.${known}` : '');
  const clean = asset.name
    .replace(/[\p{Cc}\p{Cs}]/gu, '')
    .replace(/[<>:"/\\|?*]+/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
  const base = ext && clean.toLowerCase().endsWith(ext.toLowerCase()) ? clean.slice(0, -ext.length) : clean;
  const stem = base.replace(/^[. ]+|[. ]+$/g, '');
  return stem ? `${stem}${ext}` : asset.fileName;
}

/**
 * The category a new file starts in: sounds under 15 seconds are sound effects, longer ones music.
 * The person changes it with a click.
 */
export function defaultAssetCategory(kind: AssetKind, duration?: number): string {
  if (kind === 'audio') return duration !== undefined && duration < 15 ? 'Sound effects' : 'Music';
  if (kind === 'video') return 'Videos';
  if (kind === 'image') return 'Pictures';
  return 'Other';
}

/** Cleans a category: trimmed, single spaces, the first letter upper case. */
export function cleanCategory(value: string): string {
  const text = value.replace(/\s+/g, ' ').trim().slice(0, ASSET_LIMITS.categoryLength);
  return text ? text[0]!.toUpperCase() + text.slice(1) : '';
}
