// agentctl assets: the Assets tab (shared/src/assets.ts) from a session's side. List the game's
// music, sound effects, pictures and videos, save one to a folder, or add a file (a promo clip a
// loop recorded, a sound it made).

import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { ASSET_KINDS, assetTypeFromName, type Asset, type AssetKind, type AssetsResponse, type AssetWriteResponse } from '@agent-manager-delux/shared';
import { UsageError, type ParsedArgs } from './args';
import type { Config } from './config';
import { get, getFile, post, postFile } from './send';

export const ASSETS_USAGE =
  'Usage: agentctl assets [list] [--category <name>] [--kind audio|video|image|other] [--game <name>] [--json] | ' +
  'assets get <id> [--save <folder>] | assets add <file> [--category <name>] [--name "<name>"] [--game <name>]';

const size = (bytes: number) => (bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);

export function assetLine(a: Asset): string {
  const length = a.duration !== undefined ? `, ${Math.floor(a.duration / 60)}:${String(Math.round(a.duration % 60)).padStart(2, '0')}` : '';
  const tags = a.tags.length ? `  [${a.tags.join(', ')}]` : '';
  return `${a.id}  ${a.category} / ${a.name}  (${a.fileName}, ${size(a.bytes)}${length}${a.project ? `, ${a.project}` : ''})${tags}`;
}

/** A long video takes a while to come down or go up. */
const FILE_TIMEOUT_MS = 30 * 60_000;

export async function assetsCommand(args: ParsedArgs, config: () => Config): Promise<void> {
  const { positional, flags } = args;
  const [verb = 'list', ...rest] = positional;

  if (verb === 'list') {
    const kind = flags.kind as AssetKind | undefined;
    if (kind && !ASSET_KINDS.includes(kind)) throw new UsageError(`--kind must be one of ${ASSET_KINDS.join(', ')}`);
    const fold = (s: string) => s.toLowerCase();
    const assets = (await get<AssetsResponse>(config(), '/assets')).assets
      .filter((a) => a.status === 'ready')
      .filter((a) => !kind || a.kind === kind)
      .filter((a) => !flags.category || fold(a.category) === fold(flags.category))
      .filter((a) => !flags.game || !a.project || fold(a.project) === fold(flags.game))
      .sort((a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name));
    if ('json' in flags) {
      console.log(JSON.stringify(assets, null, 2));
      return;
    }
    if (assets.length === 0) {
      console.log('No assets match. The person adds them on the Assets tab; add one with: agentctl assets add <file> --category <name>');
      return;
    }
    for (const a of assets) console.log(assetLine(a));
    console.log(`\n${assets.length} assets. Save one with: agentctl assets get <id> --save <folder>`);
    return;
  }

  if (verb === 'get') {
    const id = rest[0];
    if (!id) throw new UsageError(ASSETS_USAGE);
    const asset = (await get<AssetsResponse>(config(), '/assets')).assets.find((a) => a.id === id);
    if (!asset) throw new UsageError(`No asset with id ${id}: list them with agentctl assets`);
    const folder = resolve(flags.save ?? '.');
    mkdirSync(folder, { recursive: true });
    const bytes = await getFile(config(), `/assets/file?${new URLSearchParams({ id, download: '1' }).toString()}`, FILE_TIMEOUT_MS);
    const file = join(folder, basename(asset.fileName));
    writeFileSync(file, bytes);
    console.log(`Saved ${asset.name} to ${file} (${size(bytes.length)})`);
    return;
  }

  if (verb === 'add') {
    const path = rest[0];
    if (!path) throw new UsageError(ASSETS_USAGE);
    const total = statSync(path).size;
    const bytes = readFileSync(path);
    const fileName = basename(path);
    const made = await post<AssetWriteResponse & { parts: number; partBytes: number }>(config(), '/assets', {
      fileName,
      contentType: assetTypeFromName(fileName),
      bytes: total,
      ...(flags.category ? { category: flags.category } : {}),
      ...(flags.name ? { name: flags.name } : {}),
      ...(flags.game ? { project: flags.game } : {}),
    });
    for (let i = 0; i < made.parts; i++) {
      await postFile(config(), `/assets/part?${new URLSearchParams({ id: made.asset.id, part: String(i) }).toString()}`, bytes.subarray(i * made.partBytes, (i + 1) * made.partBytes), 'application/octet-stream');
    }
    const done = await post<AssetWriteResponse>(config(), '/assets/done', { id: made.asset.id }, 60_000);
    console.log(`Added: ${assetLine(done.asset)}`);
    return;
  }

  throw new UsageError(ASSETS_USAGE);
}
