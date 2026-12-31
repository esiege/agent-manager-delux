// The file type pictures download as: as they were uploaded, or always one type. Kept in this
// browser. The browser does the converting; the file in the manager stays as it is.

import { useSyncExternalStore } from 'react';

export type PictureFormat = 'original' | 'png' | 'jpg' | 'webp';

export const PICTURE_FORMATS: { value: PictureFormat; label: string; detail: string }[] = [
  { value: 'original', label: 'As uploaded', detail: 'Every picture downloads in the type it was added in.' },
  { value: 'png', label: 'PNG', detail: "Keeps every pixel and see-through areas. A JPG saved as PNG is a bigger file and doesn't look any better." },
  { value: 'jpg', label: 'JPG', detail: 'Small files that open anywhere. See-through areas turn white, and a little detail is lost.' },
  { value: 'webp', label: 'WebP', detail: 'Small files that keep see-through areas. A little detail is lost, and some apps cannot open them.' },
];

const MIME: Record<Exclude<PictureFormat, 'original'>, string> = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp' };

/** Still pictures a browser can redraw. Not GIF (it would stop moving) or SVG (it would lose its sharp scaling). */
const CONVERTS = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/avif', 'image/bmp']);

/** The type a picture of `contentType` is to be converted to, or null to leave the file as it is. */
export function convertsTo(contentType: string, format: PictureFormat): string | null {
  const type = contentType.toLowerCase().split(';')[0]!.trim();
  if (format === 'original' || !CONVERTS.has(type) || MIME[format] === type) return null;
  return MIME[format];
}

/** Whether a picture's first bytes say it moves: an animated WebP, AVIF or PNG. */
export function isAnimated(head: Uint8Array): boolean {
  const text = String.fromCharCode(...head.subarray(0, 4096));
  if (text.startsWith('RIFF') && text.slice(8, 16) === 'WEBPVP8X') return (head[20]! & 2) !== 0;
  if (text.slice(4, 12) === 'ftypavis') return true;
  // An animated PNG says so before its picture data starts.
  const frames = text.indexOf('acTL');
  const data = text.indexOf('IDAT');
  return text.startsWith('\x89PNG') && frames > 0 && (data < 0 || frames < data);
}

/** `name` with the extension of `type`. */
export function withExtension(name: string, type: string): string {
  const ext = Object.entries(MIME).find(([, t]) => t === type)?.[0];
  return ext ? `${name.replace(/\.(png|jpe?g|webp|avif|bmp)$/i, '')}.${ext}` : name;
}

const KEY = 'am:pictureFormat';
const listeners = new Set<() => void>();
let current: PictureFormat | null = null;

export function pictureFormat(): PictureFormat {
  if (current) return current;
  let saved: string | null = null;
  try {
    saved = localStorage.getItem(KEY);
  } catch {
    // Storage is blocked: the pick lasts for this page only.
  }
  current = PICTURE_FORMATS.find((f) => f.value === saved)?.value ?? 'original';
  return current;
}

export function setPictureFormat(format: PictureFormat): void {
  current = format;
  try {
    localStorage.setItem(KEY, format);
  } catch {
    // As above.
  }
  for (const l of listeners) l();
}

function subscribe(listener: () => void): () => void {
  // Changed in another tab.
  const onStorage = (e: StorageEvent) => {
    if (e.key !== KEY) return;
    current = null;
    listener();
  };
  listeners.add(listener);
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', onStorage);
  };
}

export function usePictureFormat(): PictureFormat {
  return useSyncExternalStore(subscribe, pictureFormat);
}
