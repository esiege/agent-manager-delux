// agentctl retro: a loop sends its day's retro to the Retro tab, and the lead reviews the others'.

import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { RETRO_KIND_LABEL, isRetroDay, type Retro, type RetroResponse, type RetroThemes, type RetroThemesResponse, type RetrosResponse } from '@agent-manager-delux/shared';
import { UsageError, type ParsedArgs } from './args';
import type { Config } from './config';
import { get, post } from './send';

export const RETRO_USAGE =
  'Usage: agentctl retro format | retro write "<loop>" --file <retro.json> [--event <id>] [--day <YYYY-MM-DD>] | retro review "<loop>" --file <review.json> [--day <YYYY-MM-DD>] | retro themes "<your lead loop>" --file <themes.json> [--event <id> | --day <YYYY-MM-DD>] | retro list [--day <YYYY-MM-DD>] [--game <name>] [--json]';

export const RETRO_FORMAT = `retro write takes:
{
  "summary": { "workedOn": "one plain line, tasks by key", "successes": "finished and proven, or \\"none\\"", "failures": "each with its cause, or \\"none\\"" },
  "items": [
    { "kind": "add | keep | drop | improve", "title": "the item in about 5 words", "text": "the item, in a line", "evidence": "what happened that day behind it",
      "measure": "how it will show that it helped" }
  ]
}
At most two items, only for what needs the person or touches other loops: say no more than you have. Small fixes to
your own rules, scripts and skills need no approval: make them. evidence is required except on a keep.

retro review takes (each part optional; ids from agentctl retro list):
{
  "corrections": ["what the summary got wrong, with the task or answer that shows it"],
  "verdicts": [{ "item": "<id>", "verdict": "yes | no", "reason": "why, in a line" }],
  "items": [ as above: your own ]
}

retro themes takes (the project's lead loop only, once the loops' retros are in):
{
  "themes": [
    { "title": "the theme in a few words", "text": "what happened, and why it matters to the project",
      "proposal": "what you'll have done if the person approves; leave out when there's nothing to decide",
      "loops": ["each loop it comes from"], "items": ["<id of each loop's item it settles>"] }
  ]
}
3 to 5 themes, most important first: problems several loops share, what the person liked or disliked, what to put
first. The person decides a theme once, for every item it lists; you're told, and give each part to its loop.`;

/** Today on this PC's clock. */
export const localDay = (now: Date) => `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

export function retroLines(r: Retro): string {
  const stamp = (iso: string) => iso.slice(0, 16).replace('T', ' ');
  const lines = [`${r.day}  ${r.loopName}  (${r.project}), covers ${r.from ? `${stamp(r.from)} to ` : 'up to '}${stamp(r.to)} UTC`];
  if (r.summary) lines.push(`  Worked on: ${r.summary.workedOn}`, `  Successes: ${r.summary.successes}`, `  Failures: ${r.summary.failures}`);
  else lines.push('  No summary sent');
  for (const c of r.corrections) lines.push(`  Correction by ${c.by}: ${c.text}`);
  for (const i of r.items) {
    lines.push(`  [${i.id}] ${RETRO_KIND_LABEL[i.kind]}, ${i.status}, by ${i.from === 'owner' ? 'the person' : i.by}: ${i.text}`);
    if (i.review) lines.push(`      ${i.review.by} says ${i.review.verdict}: ${i.review.reason}`);
    if (i.note) lines.push(`      The person: ${i.note}`);
  }
  return lines.join('\n');
}

export function themesLines(t: RetroThemes): string {
  return [
    `${t.day}  Themes  (${t.project}), by ${t.by}`,
    ...t.themes.flatMap((x) => [
      `  [${x.id}] ${x.title}, ${x.status}: ${x.text}`,
      ...(x.proposal ? [`      Proposal: ${x.proposal}`] : []),
      `      From: ${x.loops.join(', ')}${x.items.length ? `. Settles: ${x.items.join(', ')}` : ''}`,
      ...(x.note ? [`      The person: ${x.note}`] : []),
    ]),
  ].join('\n');
}

function readJsonFile(path: string | undefined): Record<string, unknown> {
  if (!path) throw new UsageError(RETRO_USAGE);
  const full = resolve(path);
  if (!existsSync(full)) throw new UsageError(`No file at ${full}`);
  try {
    // PowerShell writes a byte-order mark.
    const value: unknown = JSON.parse(readFileSync(full, 'utf8').replace(/^\uFEFF/, ''));
    if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
  } catch (e) {
    throw new UsageError(`${full} isn't JSON: ${(e as Error).message}`);
  }
  throw new UsageError(`${full} must hold a JSON object. agentctl retro format shows it.`);
}

export async function retroCommand(args: ParsedArgs, config: () => Config, agentId: () => string, loopNamed: (c: Config, name: string) => Promise<{ id: string; name: string }>): Promise<void> {
  const { positional, flags } = args;
  const [verb = 'list', name] = positional;
  if (flags.day !== undefined && !isRetroDay(flags.day)) throw new UsageError('--day takes a date such as 2026-12-22');

  if (verb === 'format') return console.log(RETRO_FORMAT);

  if (verb === 'list') {
    const game = flags.game?.trim();
    const { retros, themes = [] } = await get<RetrosResponse>(config(), `/retros${game ? `?${new URLSearchParams({ project: game })}` : ''}`);
    if ('json' in flags) return console.log(JSON.stringify(flags.day ? retros.filter((r) => r.day === flags.day) : retros, null, 2));
    const day = flags.day ?? retros[0]?.day;
    const shown = retros.filter((r) => r.day === day);
    return console.log(shown.length ? [...themes.filter((t) => t.day === day).map(themesLines), ...shown.map(retroLines)].join('\n\n') : `No retros${day ? ` on ${day}` : ' yet'}.`);
  }

  if (verb !== 'write' && verb !== 'review' && verb !== 'themes') throw new UsageError(RETRO_USAGE);
  if (!name) throw new UsageError(RETRO_USAGE);
  const body = readJsonFile(flags.file);
  const c = config();
  const loop = await loopNamed(c, name);
  if (verb === 'themes') {
    const { themes } = await post<RetroThemesResponse>(c, '/retros/themes', { ...body, loop: loop.id, agentId: agentId(), ...(flags.event ? { event: flags.event } : {}), ...(flags.day ? { day: flags.day } : {}) });
    return console.log(`Sent. On the Retro tab:\n${themesLines(themes)}`);
  }
  const { retro } = await post<RetroResponse>(c, verb === 'write' ? '/retros' : '/retros/review', { ...body, loop: loop.id, day: flags.day ?? localDay(new Date()), agentId: agentId(), ...(verb === 'write' && flags.event ? { event: flags.event } : {}) });
  console.log(`${verb === 'write' ? 'Sent' : 'Reviewed'}. On the Retro tab:\n${retroLines(retro)}`);
}
