// Saves an asset's file from the page. It comes through the manager in parts: a link to Azure
// storage opened in the browser gets Chrome's "Dangerous site" page, and one answer from the
// manager holds at most a part of a big file.

import { ASSET_LIMITS } from '@agent-manager-delux/shared';
import { assetFileUrl } from './api';
import { notifyError, notifySuccess } from './notify';

function nameFrom(disposition: string | null): string | null {
  const m = /filename\*=UTF-8''([^;]+)/i.exec(disposition ?? '');
  return m ? decodeURIComponent(m[1]!) : null;
}

/** Downloads the asset `id` (its `version`, if given), under its file name; `label` names it in messages. */
export async function downloadAsset(id: string, label: string, bytes?: number, version?: number): Promise<void> {
  if (bytes && bytes > ASSET_LIMITS.partBytes) notifySuccess(`Downloading ${label}`);
  try {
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
    const url = URL.createObjectURL(new Blob(parts, { type }));
    const a = document.createElement('a');
    a.href = url;
    a.download = name ?? label;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  } catch (e) {
    notifyError(e, `Couldn't download ${label}`);
  }
}
