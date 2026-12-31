// Finds the artifacts a session published (shared/src/artifacts.ts) in its transcript: the calls of
// the tools that publish one, and the link their answers give. Only the title, description and link
// leave the PC. `agentctl artifacts scan` reads this PC's older transcripts once, for the ones
// published before agentctl looked.

import { createReadStream, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { createInterface } from 'node:readline';
import { artifactLinks, ARTIFACT_LIMITS, type ArtifactInput, type ArtifactsPost, type ArtifactsResponse } from '@agent-manager-delux/shared';
import { UsageError, type ParsedArgs } from './args';
import type { Config } from './config';
import { defaultHome } from './connectors';
import { projectName, repoProject } from './git';
import { paths } from './paths';
import { get, post } from './send';

export const ARTIFACTS_USAGE = 'Usage: agentctl artifacts [list] [--game <name>] [--json] | artifacts add <claude.ai link> [--title "<title>"] [--game <name>] | artifacts scan';

/** The artifacts server's tools that make or change an artifact, whatever name the server has here. */
const PUBLISHES = /^mcp__.*artifacts?__(publish_files|publish_version|edit_version|create_from_type)$/i;
const DELETES = /^mcp__.*artifacts?__delete_artifact$/i;
/** Claude Docs' tool that creates a doc, which is an artifact too. */
const DOCS = /^mcp__.*Docs__(batch|create)$/i;

const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

interface Call {
  deletes: boolean;
  title?: string;
  description?: string;
  slug?: string;
}

/** What a tool call would publish, or null for any other call. */
function publishCall(name: string, rawInput: unknown): Call | null {
  const input = obj(rawInput) ?? {};
  if (DELETES.test(name)) return { deletes: true, slug: str(input.slug) };
  if (PUBLISHES.test(name)) return { deletes: false, title: str(input.title) };
  if (DOCS.test(name)) {
    const create = obj(obj(input.container)?.create);
    return create || name.endsWith('create') ? { deletes: false, title: str(create?.name) ?? str(input.name) } : null;
  }
  // Claude Code's own tool: publishing is what it does when no other action is named.
  if (name === 'Artifact') {
    const action = str(input.action);
    if (action && action !== 'publish' && action !== 'create') return null;
    const file = str(input.file_path);
    return { deletes: false, title: str(input.title) ?? (file ? basename(file.replace(/\\/g, '/')) : undefined), description: str(input.description) };
  }
  return null;
}

/** A tool answer's text blocks. */
function texts(content: unknown): string[] {
  if (typeof content === 'string') return [content];
  if (!Array.isArray(content)) return [];
  return content.flatMap((c) => str(obj(c)?.text) ?? []);
}

/** The answer's own fields: the artifacts server answers with JSON. */
function answer(blocks: readonly string[]): Record<string, unknown> {
  for (const t of blocks) {
    if (!t.startsWith('{')) continue;
    try {
      const o = obj(JSON.parse(t));
      if (o) return o;
    } catch {
      // Not JSON: its link is found in the text.
    }
  }
  return {};
}

/** Whether a line can matter, before it's parsed: tool results can be large. */
const mayMatter = (raw: string) => raw.includes('"tool_use"') ? /"name":"(?:Artifact|mcp__[^"]*(?:artifacts?|Docs)__[^"]*)"/i.test(raw) : raw.includes('"tool_result"');

/** Reads lines one at a time: a publish's answer comes some lines after its call. */
export class ArtifactScanner {
  private readonly calls = new Map<string, Call>();
  readonly found: { artifact: ArtifactInput; sessionId?: string; cwd?: string }[] = [];

  constructor(private readonly subagent = false) {}

  line(raw: string): void {
    if (!mayMatter(raw)) return;
    // An answer matters only while a publish waits for one.
    const isCall = raw.includes('"tool_use"');
    if (!isCall && ![...this.calls.keys()].some((k) => raw.includes(k))) return;
    let line: Record<string, unknown> | null;
    try {
      line = obj(JSON.parse(raw));
    } catch {
      return;
    }
    if (!line || (line.isSidechain && !this.subagent)) return;
    const content = obj(line.message)?.content;
    if (!Array.isArray(content)) return;
    for (const c of content) {
      const block = obj(c);
      if (block?.type === 'tool_use' && typeof block.id === 'string' && typeof block.name === 'string') {
        const call = publishCall(block.name, block.input);
        if (call) this.calls.set(block.id, call);
      } else if (block?.type === 'tool_result' && typeof block.tool_use_id === 'string') {
        const call = this.calls.get(block.tool_use_id);
        if (!call) continue;
        this.calls.delete(block.tool_use_id);
        if (block.is_error === true) continue;
        const artifact = this.published(call, texts(block.content), obj(line.toolUseResult) ?? {}, str(line.timestamp) ?? new Date().toISOString());
        if (artifact) this.found.push({ artifact, sessionId: str(line.sessionId), cwd: str(line.cwd) });
      }
    }
  }

  private published(call: Call, blocks: string[], result: Record<string, unknown>, at: string): ArtifactInput | null {
    if (call.deletes) return call.slug ? { slug: call.slug, deleted: true, at } : null;
    const a = answer(blocks);
    const url = artifactLinks(str(a.url))[0] ?? artifactLinks(str(result.url))[0] ?? artifactLinks(blocks.join('\n'))[0];
    if (!url) return null;
    const title = str(a.title) ?? str(result.title) ?? call.title;
    const slug = str(a.slug);
    const version = str(a.version);
    return { url, ...(slug ? { slug } : {}), ...(title ? { title } : {}), ...(call.description ? { description: call.description } : {}), ...(version ? { version } : {}), at };
  }
}

/** The artifacts published in these transcript lines, oldest first. */
export function scanArtifacts(lines: readonly string[], subagent = false): ArtifactInput[] {
  const scanner = new ArtifactScanner(subagent);
  for (const raw of lines) scanner.line(raw);
  return scanner.found.map((f) => f.artifact).slice(-ARTIFACT_LIMITS.perReport);
}

// ---- The older transcripts, once per PC ----

type Found = ArtifactsPost['artifacts'][number];

/** Every artifact this PC's kept transcripts say was published. Read a line at a time: they come to gigabytes. */
export async function scanTranscripts(projectsDir: string, machine: string): Promise<Found[]> {
  let files: string[];
  try {
    files = (readdirSync(projectsDir, { recursive: true }) as string[]).filter((f) => f.endsWith('.jsonl'));
  } catch {
    return [];
  }
  const found: Found[] = [];
  for (const file of files) {
    // A sub-agent's own transcript is all sidechain lines.
    const scanner = new ArtifactScanner(/(^|[\\/])agent-[^\\/]*$/.test(file));
    try {
      for await (const line of createInterface({ input: createReadStream(join(projectsDir, file), { highWaterMark: 1024 * 1024 }), crlfDelay: Infinity })) scanner.line(line);
    } catch {
      // A file that went, or can't be read: the rest still count.
    }
    for (const { artifact, sessionId, cwd } of scanner.found) {
      const known = cwd ? repoProject(cwd) : null;
      found.push({ ...artifact, ...(sessionId ? { agentId: `${machine}/claude/${sessionId}` } : {}), project: known ?? (cwd ? projectName(cwd) : null), ...(known ? { projectKnown: true } : {}) });
    }
  }
  return found.sort((a, b) => a.at.localeCompare(b.at));
}

/** Whether this PC's older transcripts were read already. */
export function artifactsScanned(): boolean {
  try {
    return Boolean((JSON.parse(readFileSync(paths.artifactScan(), 'utf8')) as { at?: string }).at);
  } catch {
    return false;
  }
}

async function send(config: Config, artifacts: Found[]): Promise<void> {
  for (let i = 0; i < artifacts.length; i += ARTIFACT_LIMITS.perPost) {
    const body: ArtifactsPost = { machine: config.machine, artifacts: artifacts.slice(i, i + ARTIFACT_LIMITS.perPost) };
    await post(config, '/artifacts', body, 30_000);
  }
}

export async function artifactsCommand(args: ParsedArgs, config: () => Config, caller: () => { agentId: string; project?: string | null }): Promise<void> {
  const { positional, flags } = args;
  const [verb = 'list', link] = positional;

  if (verb === 'scan') {
    const artifacts = await scanTranscripts(join(defaultHome().claudeDir, 'projects'), config().machine);
    try {
      await send(config(), artifacts);
    } catch (e) {
      // Not sent: the next session's start reads them again.
      rmSync(paths.artifactScan(), { force: true });
      throw e;
    }
    writeFileSync(paths.artifactScan(), JSON.stringify({ at: new Date().toISOString() }));
    if (!('quiet' in flags)) {
      const n = new Set(artifacts.filter((a) => a.url).map((a) => a.url)).size;
      console.log(`${n} artifact${n === 1 ? '' : 's'} in this PC's transcripts. They're on the Artifacts tab.`);
    }
    return;
  }

  if (verb === 'add') {
    if (!link || !artifactLinks(link).length) throw new UsageError(ARTIFACTS_USAGE);
    let session: { agentId?: string; project?: string | null } = {};
    try {
      session = caller();
    } catch {
      // Outside a session: it goes without one.
    }
    const project = flags.game?.trim() || session.project || projectName(process.cwd());
    await send(config(), [{ url: link, ...(flags.title ? { title: flags.title } : {}), at: new Date().toISOString(), added: true, project, ...(flags.game?.trim() ? { projectKnown: true } : {}), ...(session.agentId ? { agentId: session.agentId } : {}) }]);
    console.log(flags.game?.trim() ? `On the Artifacts tab, under ${project}.` : "It's on the Artifacts tab.");
    return;
  }

  if (verb === 'list') {
    const res = await get<ArtifactsResponse>(config(), '/artifacts');
    const game = flags.game?.trim().toLowerCase();
    const list = res.artifacts.filter((a) => !a.hiddenAt && !a.deletedAt && (!game || a.project?.toLowerCase() === game));
    if ('json' in flags) console.log(JSON.stringify(list, null, 2));
    else if (!list.length) console.log('No artifacts yet.');
    else for (const a of list) console.log(`${a.updatedAt.slice(0, 10)}  ${a.project ?? '(no project)'}  ${a.title ?? 'Untitled'}  ${a.url}`);
    return;
  }

  throw new UsageError(ARTIFACTS_USAGE);
}
