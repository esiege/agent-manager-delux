// Google Drive for the Assets tab (shared/src/assets.ts): the OAuth sign-in, and the files in the
// folder the manager keeps there. Plain REST (https://developers.google.com/drive/api/reference/rest/v3),
// so the bundle needs no SDK. Files go up through resumable sessions, a part at a time, since each
// call to the API must finish well inside the hosting's time limit.

import type { MediaFile, MediaRange } from './store/media';

const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const FILES = 'https://www.googleapis.com/drive/v3/files';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files';
const ABOUT = 'https://www.googleapis.com/drive/v3/about';
const FOLDER = 'application/vnd.google-apps.folder';
const TIMEOUT_MS = 30_000;

/**
 * The whole Drive, not only files the manager made: the person drops files into the folder in
 * Drive itself, and the tab shows, moves and trashes those too. The code only touches that folder.
 */
export const DRIVE_SCOPES = ['openid', 'email', 'https://www.googleapis.com/auth/drive'];

export class DriveError extends Error {
  constructor(
    message: string,
    /** The sign-in no longer works (revoked, or the client changed): connect again. */
    readonly signIn = false,
  ) {
    super(message);
  }
}

export const driveAuthUrl = (clientId: string, redirectUri: string, state: string) => googleAuthUrl(clientId, redirectUri, state, DRIVE_SCOPES, true);

/** Google's page that asks for `scopes`; with `along`, the sign-in also carries what was allowed before. */
export function googleAuthUrl(clientId: string, redirectUri: string, state: string, scopes: readonly string[], along: boolean, prompt = 'consent'): string {
  const q = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: scopes.join(' '),
    access_type: 'offline',
    // Always ask, so Google sends a refresh token every time.
    prompt,
    ...(along ? { include_granted_scopes: 'true' } : {}),
    state,
  });
  return `${AUTH_URL}?${q.toString()}`;
}

async function tokenCall(body: Record<string, string>): Promise<Record<string, unknown>> {
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(body).toString(),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const why = String(json.error_description ?? json.error ?? res.status);
    throw new DriveError(`Google refused the sign-in: ${why}`, json.error === 'invalid_grant' || json.error === 'invalid_client' || json.error === 'unauthorized_client');
  }
  return json;
}

/** Trades the code Google sent back for a refresh token and the account's address. */
export async function driveExchange(clientId: string, clientSecret: string, code: string, redirectUri: string): Promise<{ refreshToken: string; email: string | null; scope: string }> {
  const json = await tokenCall({ code, client_id: clientId, client_secret: clientSecret, redirect_uri: redirectUri, grant_type: 'authorization_code' });
  const refreshToken = typeof json.refresh_token === 'string' ? json.refresh_token : null;
  if (!refreshToken) throw new DriveError('Google sent no refresh token; remove the app from your Google account\'s third-party access and connect again');
  let email: string | null = null;
  if (typeof json.id_token === 'string') {
    // Straight from Google over TLS: the payload is read, not checked.
    try {
      const payload = JSON.parse(Buffer.from(json.id_token.split('.')[1] ?? '', 'base64url').toString('utf8')) as { email?: unknown };
      email = typeof payload.email === 'string' ? payload.email : null;
    } catch {
      email = null;
    }
  }
  return { refreshToken, email, scope: typeof json.scope === 'string' ? json.scope : '' };
}

// Access tokens last an hour; one per refresh token, shared by the calls an instance serves.
const tokens = new Map<string, { value: string; expires: number }>();

export function resetDriveTokens() {
  tokens.clear();
}

export interface DriveFile {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  createdTime: string;
  /** The folder it's in. */
  parent: string;
  /** Seconds, for videos Drive has looked at. */
  duration?: number;
}

export interface DriveCredentials {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
}

/** An access token for a sign-in, kept for its hour. */
export async function googleAccessToken(creds: DriveCredentials): Promise<string> {
  const cached = tokens.get(creds.refreshToken);
  if (cached && cached.expires > Date.now() + 60_000) return cached.value;
  const json = await tokenCall({ client_id: creds.clientId, client_secret: creds.clientSecret, refresh_token: creds.refreshToken, grant_type: 'refresh_token' });
  const value = String(json.access_token ?? '');
  tokens.set(creds.refreshToken, { value, expires: Date.now() + Number(json.expires_in ?? 3600) * 1000 });
  return value;
}

/** After a refusal: the next call gets a new one. */
export function forgetGoogleToken(creds: DriveCredentials) {
  tokens.delete(creds.refreshToken);
}

export class DriveClient {
  constructor(private readonly creds: DriveCredentials) {}

  private async call(url: string, init: { method?: string; headers?: Record<string, string>; body?: string | Buffer } = {}, allow: number[] = []): Promise<Response> {
    const res = await fetch(url, {
      method: init.method ?? 'GET',
      headers: { authorization: `Bearer ${await googleAccessToken(this.creds)}`, ...init.headers },
      body: init.body,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (res.ok || allow.includes(res.status)) return res;
    const text = await res.text().catch(() => '');
    let why = `${res.status}`;
    try {
      why = (JSON.parse(text) as { error?: { message?: string } }).error?.message ?? why;
    } catch {
      // Not JSON.
    }
    if (res.status === 401) {
      forgetGoogleToken(this.creds);
      throw new DriveError(`Google Drive refused the sign-in: ${why}`, true);
    }
    throw new DriveError(`Google Drive answered ${res.status}: ${why}`);
  }

  private async json<T>(url: string, init: { method?: string; headers?: Record<string, string>; body?: string | Buffer } = {}): Promise<T> {
    return (await (await this.call(url, init)).json()) as T;
  }

  /** The folder with this name in `parent` (the Drive's root when null), made if it isn't there. */
  /** The folder of that name in `parent` (null: the top of the Drive), or null when there's none. */
  async findFolder(name: string, parent: string | null): Promise<string | null> {
    const q = `name = '${name.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}' and mimeType = '${FOLDER}' and '${parent ?? 'root'}' in parents and trashed = false`;
    const found = await this.json<{ files: { id: string }[] }>(`${FILES}?${new URLSearchParams({ q, fields: 'files(id)', pageSize: '1' }).toString()}`);
    return found.files[0]?.id ?? null;
  }

  /** Whether the folder holds nothing (that isn't trashed). */
  async isEmpty(id: string): Promise<boolean> {
    const q = new URLSearchParams({ q: `'${id}' in parents and trashed = false`, fields: 'files(id)', pageSize: '1' });
    return (await this.json<{ files: unknown[] }>(`${FILES}?${q.toString()}`)).files.length === 0;
  }

  async folder(name: string, parent: string | null): Promise<string> {
    const found = await this.findFolder(name, parent);
    if (found) return found;
    const made = await this.json<{ id: string }>(`${FILES}?fields=id`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name, mimeType: FOLDER, ...(parent ? { parents: [parent] } : {}) }),
    });
    return made.id;
  }

  /** Whether the folder is still there (not trashed). */
  async exists(id: string): Promise<boolean> {
    const res = await this.call(`${FILES}/${id}?fields=trashed`, {}, [404]);
    if (res.status === 404) return false;
    return !((await res.json()) as { trashed?: boolean }).trashed;
  }

  private async children(parent: string): Promise<(DriveFile & { folder: boolean })[]> {
    const out: (DriveFile & { folder: boolean })[] = [];
    let pageToken: string | undefined;
    do {
      const q = new URLSearchParams({
        q: `'${parent}' in parents and trashed = false`,
        fields: 'nextPageToken, files(id, name, mimeType, size, createdTime, videoMediaMetadata(durationMillis))',
        pageSize: '1000',
        ...(pageToken ? { pageToken } : {}),
      });
      const page = await this.json<{
        nextPageToken?: string;
        files: { id: string; name: string; mimeType: string; size?: string; createdTime: string; videoMediaMetadata?: { durationMillis?: string } }[];
      }>(`${FILES}?${q.toString()}`);
      for (const f of page.files) {
        const ms = Number(f.videoMediaMetadata?.durationMillis);
        out.push({
          id: f.id,
          name: f.name,
          mimeType: f.mimeType,
          size: Number(f.size ?? 0),
          createdTime: f.createdTime,
          parent,
          folder: f.mimeType === FOLDER,
          ...(ms > 0 ? { duration: ms / 1000 } : {}),
        });
      }
      pageToken = page.nextPageToken;
    } while (pageToken);
    return out;
  }

  /**
   * The folder's files two levels down (a project's folder, then a folder in it), each with the
   * names of the folders it's in; and every folder there, by its path. Deeper folders are left
   * out, and so are Google Docs and other files with no bytes of their own.
   */
  async tree(root: string): Promise<{ files: (DriveFile & { path: string[] })[]; folders: { id: string; path: string[] }[] }> {
    const files: (DriveFile & { path: string[] })[] = [];
    const folders: { id: string; path: string[] }[] = [];
    const walk = async (id: string, path: string[]) => {
      const inside = await this.children(id);
      for (const f of inside) {
        if (!f.folder) {
          if (!f.mimeType.startsWith('application/vnd.google-apps.')) files.push({ ...f, path });
        } else if (path.length < 2) {
          folders.push({ id: f.id, path: [...path, f.name] });
        }
      }
      await Promise.all(inside.filter((f) => f.folder && path.length < 2).map((f) => walk(f.id, [...path, f.name])));
    };
    await walk(root, []);
    return { files, folders };
  }

  /** Starts a resumable upload into `parent`; answers the session's address, which parts go to. */
  async startUpload(name: string, contentType: string, size: number, parent: string): Promise<string> {
    const res = await this.call(`${UPLOAD}?uploadType=resumable&fields=id`, {
      method: 'POST',
      headers: { 'content-type': 'application/json; charset=UTF-8', 'x-upload-content-type': contentType, 'x-upload-content-length': String(size) },
      body: JSON.stringify({ name, parents: [parent] }),
    });
    const session = res.headers.get('location');
    if (!session) throw new DriveError('Google Drive started no upload session');
    return session;
  }

  /** Sends bytes start.. of an upload of `total`; answers the file's id once it's whole, else null. */
  async putChunk(session: string, start: number, bytes: Buffer, total: number): Promise<string | null> {
    const res = await fetch(session, {
      method: 'PUT',
      headers: { 'content-length': String(bytes.length), 'content-range': `bytes ${start}-${start + bytes.length - 1}/${total}` },
      body: bytes,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (res.status === 308) return null;
    if (!res.ok) throw new DriveError(`Google Drive refused part of the upload: ${res.status} ${await res.text().catch(() => '')}`.trim());
    return ((await res.json()) as { id: string }).id;
  }

  /** The file's bytes, or a range of them; null when it's gone. */
  async get(id: string, range?: MediaRange): Promise<MediaFile | null> {
    const res = await this.call(`${FILES}/${id}?alt=media`, { headers: range ? { range: `bytes=${range.start}-${range.end}` } : {} }, [404]);
    if (res.status === 404) return null;
    const bytes = Buffer.from(await res.arrayBuffer());
    const total = /\/(\d+)$/.exec(res.headers.get('content-range') ?? '')?.[1];
    return { bytes, size: total ? Number(total) : bytes.length };
  }

  /** The file's size as Drive has it; null when it's gone. */
  async size(id: string): Promise<number | null> {
    const res = await this.call(`${FILES}/${id}?fields=size`, {}, [404]);
    if (res.status === 404) return null;
    return Number(((await res.json()) as { size?: string }).size ?? 0);
  }

  /** Room left in the Google account; null when it has no limit. */
  async freeBytes(): Promise<number | null> {
    const { storageQuota: q } = await this.json<{ storageQuota?: { limit?: string; usage?: string } }>(`${ABOUT}?fields=storageQuota(limit,usage)`);
    return q?.limit === undefined ? null : Math.max(0, Number(q.limit) - Number(q.usage ?? 0));
  }

  /** To Drive's trash, where the person can still restore it for 30 days. */
  async trash(id: string): Promise<void> {
    await this.call(`${FILES}/${id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ trashed: true }) }, [404]);
  }

  /** Puts the file in `parent` only, renamed to `name` when given. */
  async moveTo(id: string, parent: string, name?: string): Promise<void> {
    const { parents } = await this.json<{ parents?: string[] }>(`${FILES}/${id}?fields=parents`);
    const old = (parents ?? []).filter((p) => p !== parent);
    if (old.length === 0 && parents?.includes(parent) && name === undefined) return;
    const q = new URLSearchParams({ addParents: parent, ...(old.length ? { removeParents: old.join(',') } : {}), fields: 'id' });
    await this.call(`${FILES}/${id}?${q.toString()}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(name === undefined ? {} : { name }) });
  }
}
