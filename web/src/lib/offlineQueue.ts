// Offline changes: a change (a POST) that can't reach the manager is kept in this browser's storage and
// sent, in the order it was made, when the connection comes back. Nothing kept is ever dropped by itself:
// a change the server turns down stays as "failed" until you retry or discard it (the sync icon and Settings).

import { useSyncExternalStore } from 'react';

const QUEUE_KEY = 'am:offlineQueue';
const SENT_KEY = 'am:offlineSent';
const SETTINGS_KEY = 'am:offlineSettings';

/** Files bigger than this aren't kept (browser storage holds about 5 MB in all). */
export const MAX_QUEUED_FILE_BYTES = 2 * 1024 * 1024;
/** How many sent changes the panel lists. */
const SENT_KEPT = 20;
/** While changes wait and the browser says it's online, try again this often. */
const RETRY_MS = 30_000;

export interface QueuedFile {
  /** Base64 of the file's bytes. */
  base64: string;
  contentType: string;
  size: number;
}

export type QueuedStatus = 'waiting' | 'sending' | 'failed';

export interface QueuedChange {
  id: string;
  path: string;
  body?: unknown;
  file?: QueuedFile;
  /** What it is, in words ("Save task"). */
  label: string;
  /** A short piece of what it says, if it has one (a title, a comment's start). */
  detail?: string;
  queuedAt: string;
  status: QueuedStatus;
  attempts: number;
  lastTriedAt?: string;
  /** Why the last try failed. */
  error?: string;
}

export interface SentChange {
  id: string;
  label: string;
  detail?: string;
  queuedAt: string;
  sentAt: string;
}

export interface OfflineSettings {
  /** Keep changes made while offline and send them later. On unless switched off. */
  enabled: boolean;
  /** Show the sync icon even when there's nothing to say. */
  alwaysShowIcon: boolean;
}

export interface OfflineState {
  items: QueuedChange[];
  sent: SentChange[];
  settings: OfflineSettings;
  online: boolean;
  syncing: boolean;
  /** When the last change went through (ms), so the icon can show "all sent" for a moment. */
  lastSentAt: number;
}

/** The result of sending one kept change. `network` means it still can't reach the manager: try later. */
export type SendOutcome = { ok: true } | { ok: false; network: boolean; auth?: boolean; message: string };

export type Sender = (change: QueuedChange) => Promise<SendOutcome>;

/** Thrown in place of a change that couldn't be sent now and was kept to send later. */
export class QueuedOfflineError extends Error {
  readonly queued = true;
  constructor(readonly change: QueuedChange) {
    super(`You're offline: "${change.label}" is saved in this browser and will be sent when you're back online.`);
    this.name = 'QueuedOfflineError';
  }
}

export function isQueuedOffline(e: unknown): e is QueuedOfflineError {
  return e instanceof QueuedOfflineError;
}

// Changes that need their answer at once, or that are one step of several, can't wait for later.
const NEVER_KEPT = [
  /^\/assets(\?|$)/, // starts an upload whose parts follow
  /^\/assets\/(part|done|version|drive\/sync)/,
  /^\/chat\/(media|stop|name)/,
  /^\/keys(\?|$)/, // a new key is shown only once
  /^\/bottlenecks(\?|$)/, // runs a report and shows it
  /^\/tests\/describe/,
  /^\/subscriptions\/(sign-in|ping)/,
];

/** Uploads that only attach a file to something that exists, so they can wait. */
const FILES_KEPT = [/^\/tasks\/media\?/, /^\/feedback\/answer-media\?/];

export function canKeep(path: string, hasFile: boolean): boolean {
  if (NEVER_KEPT.some((re) => re.test(path))) return false;
  if (hasFile) return FILES_KEPT.some((re) => re.test(path));
  return true;
}

const LABELS: Record<string, string> = {
  '/tasks': 'Save task',
  '/tasks/delete': 'Delete task',
  '/tasks/move': 'Move task',
  '/tasks/media': 'Attach picture to task',
  '/tasks/comment': 'Comment on task',
  '/tasks/project-comment': 'Comment on project',
  '/feedback/respond': 'Answer feedback',
  '/feedback/close-many': 'Close feedback',
  '/feedback/answer-media': 'Attach file to answer',
  '/messages': 'Send message',
  '/chat': 'Chat message',
  '/loops/update': 'Change loop',
  '/loops/comment': 'Comment on loop',
  '/releases/notes': 'Release notes',
  '/projects/settings': 'Project settings',
  '/machine-names': 'Name PC',
  '/assets/update': 'Change asset',
};

/** "Save task", or for a path without its own name, its words ("Loops · run now"). */
export function labelFor(path: string): string {
  const bare = path.split('?')[0] ?? path;
  const known = LABELS[bare];
  if (known) return known;
  const words = bare
    .replace(/^\//, '')
    .split('/')
    .map((part) => part.replace(/-/g, ' '));
  const [first = 'Change', ...rest] = words;
  const head = first.charAt(0).toUpperCase() + first.slice(1);
  return rest.length ? `${head} · ${rest.join(' ')}` : head;
}

/** A short piece of what the change says, from the fields a person would recognize it by. */
export function detailFor(path: string, body: unknown): string | undefined {
  const query = path.includes('?') ? new URLSearchParams(path.slice(path.indexOf('?') + 1)) : null;
  const name = query?.get('name');
  if (name) return clip(name);
  if (!body || typeof body !== 'object') return undefined;
  const record = body as Record<string, unknown>;
  for (const key of ['title', 'name', 'text', 'answer', 'comment', 'message', 'notes', 'key', 'id']) {
    const value = record[key];
    if (typeof value === 'string' && value.trim()) return clip(value);
  }
  return undefined;
}

function clip(text: string): string {
  const one = text.replace(/\s+/g, ' ').trim();
  return one.length > 80 ? `${one.slice(0, 79)}…` : one;
}

// ---- storage ----

function storage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

function readJson(key: string): unknown {
  try {
    return JSON.parse(storage()?.getItem(key) ?? 'null');
  } catch {
    return null;
  }
}

function loadItems(): QueuedChange[] {
  const raw = readJson(QUEUE_KEY);
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((v): v is QueuedChange => !!v && typeof v === 'object' && typeof v.id === 'string' && typeof v.path === 'string')
    // A send cut off by closing the tab didn't finish: it waits again.
    .map((item) => (item.status === 'sending' ? { ...item, status: 'waiting' as const } : item));
}

function loadSent(): SentChange[] {
  const raw = readJson(SENT_KEY);
  return Array.isArray(raw) ? raw.filter((v): v is SentChange => !!v && typeof v === 'object' && typeof v.id === 'string') : [];
}

function loadSettings(): OfflineSettings {
  const raw = readJson(SETTINGS_KEY);
  const saved = raw && typeof raw === 'object' ? (raw as Partial<OfflineSettings>) : {};
  return { enabled: saved.enabled !== false, alwaysShowIcon: saved.alwaysShowIcon === true };
}

function browserOnline(): boolean {
  return typeof navigator === 'undefined' || navigator.onLine !== false;
}

let state: OfflineState = {
  items: loadItems(),
  sent: loadSent(),
  settings: loadSettings(),
  online: browserOnline(),
  syncing: false,
  lastSentAt: 0,
};
const listeners = new Set<() => void>();

function emit(): void {
  listeners.forEach((listener) => listener());
}

/** Saves the list; false when the browser wouldn't (storage full or off). */
function saveItems(items: QueuedChange[]): boolean {
  const store = storage();
  if (!store) return false;
  try {
    if (items.length === 0) store.removeItem(QUEUE_KEY);
    else store.setItem(QUEUE_KEY, JSON.stringify(items));
    return true;
  } catch {
    return false;
  }
}

function setItems(items: QueuedChange[]): boolean {
  const saved = saveItems(items);
  state = { ...state, items };
  emit();
  return saved;
}

function patchItem(id: string, change: Partial<QueuedChange>): void {
  setItems(state.items.map((item) => (item.id === id ? { ...item, ...change } : item)));
}

function addSent(item: QueuedChange): void {
  const entry: SentChange = {
    id: item.id,
    label: item.label,
    ...(item.detail ? { detail: item.detail } : {}),
    queuedAt: item.queuedAt,
    sentAt: new Date().toISOString(),
  };
  const sent = [entry, ...state.sent].slice(0, SENT_KEPT);
  try {
    storage()?.setItem(SENT_KEY, JSON.stringify(sent));
  } catch {
    // Only the list of what went out: it lasts for this page.
  }
  state = { ...state, sent, lastSentAt: Date.now() };
}

// ---- reading and changing ----

export function getOfflineState(): OfflineState {
  return state;
}

export function subscribeOffline(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useOfflineState(): OfflineState {
  return useSyncExternalStore(subscribeOffline, getOfflineState);
}

export function setOfflineSettings(change: Partial<OfflineSettings>): void {
  const settings = { ...state.settings, ...change };
  try {
    storage()?.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // Lasts for this page.
  }
  state = { ...state, settings };
  emit();
}

/** Whether a new change should wait behind ones already kept, so they arrive in the order made. */
export function hasWaiting(): boolean {
  return state.items.some((item) => item.status === 'waiting' || item.status === 'sending');
}

function newId(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

/**
 * Keeps a change to send later. Returns it, or null when it can't be kept (switched off, a kind that
 * can't wait, a file too big, or the browser's storage is full or off), and the caller fails as usual.
 */
export function keepChange(path: string, body: unknown, file?: QueuedFile): QueuedChange | null {
  if (!state.settings.enabled || !canKeep(path, !!file)) return null;
  if (file && file.size > MAX_QUEUED_FILE_BYTES) return null;
  const detail = detailFor(path, body);
  const item: QueuedChange = {
    id: newId(),
    path,
    ...(body === undefined ? {} : { body }),
    ...(file ? { file } : {}),
    label: labelFor(path),
    ...(detail ? { detail } : {}),
    queuedAt: new Date().toISOString(),
    status: 'waiting',
    attempts: 0,
  };
  const items = [...state.items, item];
  if (!saveItems(items)) return null;
  state = { ...state, items };
  emit();
  scheduleRetry();
  return item;
}

/** Throws a kept change away (you said so). */
export function discardChange(id: string): void {
  setItems(state.items.filter((item) => item.id !== id));
}

export function discardAllFailed(): void {
  setItems(state.items.filter((item) => item.status !== 'failed'));
}

export function clearSent(): void {
  try {
    storage()?.removeItem(SENT_KEY);
  } catch {
    // Nothing to clear.
  }
  state = { ...state, sent: [] };
  emit();
}

/** Puts a failed change back in line, and sends what's waiting. */
export function retryChange(id: string): Promise<void> {
  patchItem(id, { status: 'waiting' });
  return flushOffline();
}

export function retryAll(): Promise<void> {
  setItems(state.items.map((item) => (item.status === 'failed' ? { ...item, status: 'waiting' as const } : item)));
  return flushOffline();
}

// ---- sending ----

let sender: Sender | null = null;
let flushing: Promise<void> | null = null;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
type SyncListener = (result: { sent: number; failed: number }) => void;
const syncListeners = new Set<SyncListener>();

/** Called by the API client with how to send one kept change. */
export function setOfflineSender(send: Sender): void {
  sender = send;
}

/** Told after each pass that sent or failed something, for a notice. */
export function onOfflineSync(listener: SyncListener): () => void {
  syncListeners.add(listener);
  return () => syncListeners.delete(listener);
}

function scheduleRetry(): void {
  if (retryTimer || typeof window === 'undefined') return;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    if (hasWaiting()) void flushOffline().finally(() => hasWaiting() && scheduleRetry());
  }, RETRY_MS);
}

/** Runs fn with this site's other tabs kept out, so two tabs don't send the same change. */
async function alone(fn: () => Promise<void>): Promise<void> {
  const locks = typeof navigator !== 'undefined' ? (navigator as Navigator & { locks?: LockManager }).locks : undefined;
  if (locks?.request) {
    await locks.request('am-offline-sync', async () => {
      // Another tab may have sent some while this one waited for the lock.
      state = { ...state, items: loadItems() };
      await fn();
    });
  } else {
    await fn();
  }
}

/** Sends what's waiting, oldest first. Stops at the first one that still can't reach the manager. */
export function flushOffline(): Promise<void> {
  if (flushing) return flushing;
  if (!sender || !hasWaiting()) return Promise.resolve();
  const send = sender;
  flushing = (async () => {
    state = { ...state, syncing: true };
    emit();
    let sent = 0;
    let failed = 0;
    try {
      await alone(async () => {
        for (;;) {
          const next = state.items.find((item) => item.status === 'waiting');
          if (!next) break;
          patchItem(next.id, { status: 'sending', attempts: next.attempts + 1, lastTriedAt: new Date().toISOString() });
          let outcome: SendOutcome;
          try {
            outcome = await send(next);
          } catch (e) {
            outcome = { ok: false, network: true, message: e instanceof Error ? e.message : String(e) };
          }
          if (outcome.ok) {
            addSent(next);
            setItems(state.items.filter((item) => item.id !== next.id));
            sent += 1;
          } else if (outcome.network || outcome.auth) {
            // Still offline, or signed out: it waits, and so does everything after it.
            patchItem(next.id, { status: 'waiting', error: outcome.message });
            break;
          } else {
            // The server turned it down: it's kept as failed for you to look at, and the rest go on.
            patchItem(next.id, { status: 'failed', error: outcome.message });
            failed += 1;
          }
        }
      });
    } finally {
      state = { ...state, syncing: false };
      emit();
      flushing = null;
      if (hasWaiting()) scheduleRetry();
      if (sent || failed) syncListeners.forEach((l) => l({ sent, failed }));
    }
  })();
  return flushing;
}

if (typeof window !== 'undefined') {
  window.addEventListener('online', () => {
    state = { ...state, online: true };
    emit();
    void flushOffline();
  });
  window.addEventListener('offline', () => {
    state = { ...state, online: false };
    emit();
  });
  // Another tab kept, sent or discarded changes.
  window.addEventListener('storage', (event) => {
    if (event.key !== null && event.key !== QUEUE_KEY && event.key !== SENT_KEY && event.key !== SETTINGS_KEY) return;
    state = { ...state, items: state.syncing ? state.items : loadItems(), sent: loadSent(), settings: loadSettings() };
    emit();
  });
}

// ---- files ----

export async function blobToBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  return btoa(binary);
}

export function base64ToBlob(base64: string, contentType: string): Blob {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: contentType });
}

/** For tests: start over from what storage holds now. */
export function resetOfflineForTests(): void {
  state = { items: loadItems(), sent: loadSent(), settings: loadSettings(), online: browserOnline(), syncing: false, lastSentAt: 0 };
  flushing = null;
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = null;
}
