import { assetKind, assetTypeFromName, type AssetKind } from '@agent-manager-delux/shared';

const KIND_WORD: Record<AssetKind, string> = { image: 'a picture', audio: 'a sound', video: 'a video', other: 'a file' };

/**
 * The file to upload in place of an asset, or why it can't replace it: it takes the asset's file
 * name (keeping its own extension), so versions never need renaming; it must be the same kind.
 */
export function replacementFile(target: { name: string; fileName: string; kind: AssetKind }, file: File): File | string {
  const type = file.type || assetTypeFromName(file.name);
  if (target.kind !== 'other' && assetKind(type) !== target.kind) return `${file.name} isn't ${KIND_WORD[target.kind]} like "${target.name}"`;
  const ext = /\.[A-Za-z0-9]+$/.exec(file.name)?.[0] ?? '';
  return new File([file], `${target.fileName.replace(/\.[A-Za-z0-9]+$/, '')}${ext}`, { type });
}
