// Saves an asset's file from the page. It comes through the manager in parts: a link to Azure
// storage opened in the browser gets Chrome's "Dangerous site" page, and one answer from the
// manager holds at most a part of a big file.

import { ASSET_LIMITS } from '@agent-manager-delux/shared';
import { assetFileUrl } from './api';
import { notifyError, notifySuccess } from './notify';
import { convertsTo, isAnimated, pictureFormat, withExtension, type PictureFormat } from './pictureFormat';

function nameFrom(disposition: string | null): string | null {
  const m = /filename\*=UTF-8''([^;]+)/i.exec(disposition ?? '');
  return m ? decodeURIComponent(m[1]!) : null;
}

/** The asset `id`'s whole file (its `version`, if given), fetched from the manager in parts, and its file name if the manager gave one. */
async function fetchAsset(id: string, bytes?: number, version?: number): Promise<{ blob: Blob; name: string | null }> {
  const parts: Blob[] = [];
  let at = 0;
  let total = bytes ?? Infinity;
  let name: string | null = null;
  let type = '';
  while (at < total) {
    const res = await fetch(assetFileUrl(id, true, version), { headers: { range: `bytes=${at}-${at + ASSET_LIMITS.partBytes - 1}` } });
    if (!res.ok) throw new Error(`The manager answered ${res.status}`);
    name ??= nameFrom(res.headers.get('content-disposition'));
    type ||= res.headers.get('content-type') ?? '';
    const part = await res.blob();
    parts.push(part);
    at += part.size;
    const range = /\/(\d+)$/.exec(res.headers.get('content-range') ?? '');
    // A whole answer (200), or one with no size, is the end.
    total = res.status === 206 && range ? Number(range[1]) : at;
    if (!part.size && at < total) throw new Error('The file ended early');
  }
  return { blob: new Blob(parts, { type }), name };
}

/** A picture redrawn as another type. The answer's own type says what the browser made. */
async function redraw(blob: Blob, type: string): Promise<Blob> {
  const bitmap = await createImageBitmap(blob);
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const g = canvas.getContext('2d')!;
  if (type === 'image/jpeg') {
    // JPG has no see-through areas: without this they'd turn black.
    g.fillStyle = '#fff';
    g.fillRect(0, 0, canvas.width, canvas.height);
  }
  g.drawImage(bitmap, 0, 0);
  bitmap.close();
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("The picture couldn't be converted"))), type, 0.92));
}

/**
 * Downloads the asset `id` (its `version`, if given), under the name it has on the Assets tab; `label` names
 * it in messages. A picture is converted to the type picked in Settings, or to `format` if given.
 */
export async function downloadAsset(id: string, label: string, bytes?: number, version?: number, format: PictureFormat = pictureFormat()): Promise<void> {
  if (bytes && bytes > ASSET_LIMITS.partBytes) notifySuccess(`Downloading ${label}`);
  try {
    const file = await fetchAsset(id, bytes, version);
    let blob = file.blob;
    let name = file.name ?? label;
    const to = convertsTo(blob.type, format);
    if (to && !isAnimated(new Uint8Array(await blob.slice(0, 4096).arrayBuffer()))) {
      try {
        blob = await redraw(blob, to);
        name = withExtension(name, blob.type);
      } catch (e) {
        notifyError(e, `Couldn't convert ${label}, so it downloaded as uploaded`);
      }
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  } catch (e) {
    notifyError(e, `Couldn't download ${label}`);
  }
}

/** Puts the image asset `id`'s full-size picture (its `version`, if given) on the clipboard; `label` names it in messages. */
export async function copyAssetImage(id: string, label: string, bytes?: number, version?: number): Promise<void> {
  try {
    // The clipboard is handed a promise right away: Safari only lets the page write while the click is still fresh.
    const png = fetchAsset(id, bytes, version).then(({ blob }) => (blob.type === 'image/png' ? blob : redraw(blob, 'image/png')));
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
    notifySuccess(`Copied ${label}`);
  } catch (e) {
    notifyError(e, `Couldn't copy ${label}`);
  }
}
