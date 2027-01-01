// Uploading a build to Steam from this PC (shared/src/steamUpload.ts). The heartbeat opens a window
// that runs `agentctl steam run <id>`: the steps the game's Steam profile names, in order, each one a
// PowerShell script inside the project's folder, stopping at the first that fails. It asks the
// manager before each step, which is also where an upload the owner didn't start is refused.
//
// A step that signs in to Steam has this window's own keyboard and screen: nothing typed or shown
// there passes through agentctl. How it went is read from its exit code and SteamPipe's own log files.

import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import {
  STEAM_UPLOAD,
  fillSteamText,
  isSteamBuildName,
  lineWith,
  steamBuildIdIn,
  steamRunActive,
  steamRunSteps,
  steamStepArgs,
  type SteamPackageWatch,
  type SteamPackagedInput,
  type SteamPcInput,
  type SteamPcResponse,
  type SteamRun,
  type SteamUpload,
  type SteamUploadStep,
  type SteamUploadView,
} from '@agent-manager-delux/shared';
import { UsageError } from './args';
import type { Config } from './config';
import { logLine } from './files';
import { findRepoRoot } from './git';
import { paths } from './paths';
import { resumeCommand, spawnWindow } from './resume';
import { SendError, get, post } from './send';
import { listSessions } from './sessions';

const RUN_ID = /^[A-Za-z0-9-]{1,40}$/;
const OUTPUT_KEPT = 1_000_000;
const LOG_MOST = 50_000_000;

type Say = SteamPcInput extends infer T ? (T extends unknown ? Omit<T, 'id' | 'machine'> : never) : never;

export const steamDeps = {
  wait: (ms: number) => new Promise<void>((r) => setTimeout(r, ms)),
  print: (line = '') => console.log(line),
  folders: (project: string) => projectFolders(project),
  run: (file: string, args: string[], cwd: string, reads: boolean, env: Record<string, string>) => runPowerShell(file, args, cwd, reads, env),
  /** Asks here, at this window. '' with nobody to answer. */
  ask: (question: string): string => {
    process.stdout.write(`${question} `);
    const buffer = Buffer.alloc(1024);
    try {
      return buffer.toString('utf8', 0, readSync(0, buffer, 0, buffer.length, null)).trim();
    } catch {
      return '';
    }
  },
};

// ---- The heartbeat's part ----

/** Opens a window for each, once: a second order for one whose window is there already is the first one's echo. */
export async function openSteamRuns(config: Config, runs: { id: string; name: string }[], open = spawnWindow): Promise<void> {
  if (!config.messages) return;
  for (const { id, name } of runs) {
    if (!RUN_ID.test(id)) continue;
    const dir = join(dirname(paths.config()), 'resume');
    const file = join(dir, `steam-${id}.cmd`);
    if (existsSync(file)) continue;
    const command = resumeCommand(file);
    if (!command) {
      logLine('steam: uploads run on Windows only');
      continue;
    }
    mkdirSync(dir, { recursive: true });
    const script = process.argv[1] ?? paths.script();
    const title = name.replace(/[^A-Za-z0-9 .-]/g, '').slice(0, 60);
    writeFileSync(file, ['@echo off', `title Steam: ${title}`, `"${process.execPath}" "${script}" steam run ${id}`, 'echo.', 'pause', 'exit', ''].join('\r\n'));
    try {
      await open(command, dir);
      logLine(`steam: opened the window for ${id}`);
    } catch (e) {
      rmSync(file, { force: true });
      logLine(`steam: couldn't open the window for ${id}: ${(e as Error).message}`);
    }
  }
}

// ---- The project's folder ----

/** Where this project's sessions ran on this PC, latest first, and for a git worktree the repo it belongs to. */
function projectFolders(project: string): string[] {
  const mine = listSessions()
    .filter((s) => s.project.toLowerCase() === project.toLowerCase())
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  const out = new Set<string>();
  for (const s of mine) {
    const root = findRepoRoot(s.cwd) ?? s.cwd;
    out.add(root);
    try {
      const main = /^gitdir:\s*(.+?)[\\/]\.git[\\/]worktrees[\\/]/m.exec(readFileSync(join(root, '.git'), 'utf8'))?.[1];
      if (main) out.add(resolve(root, main));
    } catch {
      // Not a worktree.
    }
  }
  return [...out].filter((f) => existsSync(f));
}

/** The build a package says it is, in a build.txt beside its folder; null when it has none. */
function packagedBuild(folder: string, upload: SteamUpload): string | null {
  try {
    return readFileSync(join(folder, dirname(upload.package), 'build.txt'), 'utf8').trim() || null;
  } catch {
    return null;
  }
}

/** The project's folder that holds the package: the one whose package is the build asked for, if any. */
function folderFor(run: SteamRun, folders: string[]): string {
  const having = folders.filter((f) => existsSync(join(f, run.upload.package)));
  const found = having.find((f) => packagedBuild(f, run.upload) === run.upload.build) ?? having[0];
  if (found) return found;
  throw new Error(
    folders.length
      ? `No folder of ${run.game} on this PC has ${run.upload.package}`
      : `This PC has no recent session in ${run.game}, so its folder isn't known: open one there first`,
  );
}

/** The latest finished package among the project's folders. */
function latestPackage(folders: string[], pack: string): { build: string; builtAt: string } | null {
  let latest: { build: string; builtAt: string } | null = null;
  for (const f of folders) {
    if (!existsSync(join(f, pack))) continue;
    try {
      const file = join(f, dirname(pack), 'build.txt');
      const build = readFileSync(file, 'utf8').trim();
      const builtAt = statSync(file).mtime.toISOString();
      if (isSteamBuildName(build) && (!latest || builtAt > latest.builtAt)) latest = { build, builtAt };
    } catch {
      // No build.txt here, or it's being written: the next beat looks again.
    }
  }
  return latest;
}

/** The heartbeat's: says when a finished package here is another build, so the Steam panel names it by itself. */
export async function reportSteamPackages(config: Config, watched: SteamPackageWatch[]): Promise<void> {
  for (const w of watched) {
    try {
      const found = latestPackage(steamDeps.folders(w.game), w.package);
      if (!found || (found.build === w.build && found.builtAt === w.builtAt)) continue;
      await post(config, '/steam/packaged', { game: w.game, machine: config.machine, package: w.package, ...found } satisfies SteamPackagedInput, 20_000);
      logLine(`steam: ${w.game}'s package is ${found.build}`);
    } catch (e) {
      logLine(`steam: couldn't say which build ${w.game}'s package is: ${(e as Error).message}`);
    }
  }
}

// ---- The steps ----

/** What a folder's log files hold now, to tell later what a step wrote. */
type Logs = Map<string, string>;
function readLogs(folder: string | null): Logs {
  const out: Logs = new Map();
  if (!folder || !existsSync(folder)) return out;
  for (const name of readdirSync(folder)) {
    if (!/\.(log|txt)$/i.test(name)) continue;
    const file = join(folder, name);
    try {
      const s = statSync(file);
      if (s.isFile() && s.size <= LOG_MOST) out.set(file, readFileSync(file, 'utf8'));
    } catch {
      // Being written: the next look has it.
    }
  }
  return out;
}
function writtenSince(before: Logs, after: Logs): string | null {
  const parts: string[] = [];
  for (const [file, text] of after) {
    const was = before.get(file);
    if (was === text) continue;
    parts.push(was && text.startsWith(was) ? text.slice(was.length) : text);
  }
  return parts.length ? parts.join('\n') : null;
}

async function runScript(folder: string, step: SteamUploadStep, run: SteamRun): Promise<{ code: number; output: string }> {
  const root = resolve(folder);
  const file = resolve(root, step.script);
  if (!file.startsWith(root + sep)) throw new Error(`${step.script} isn't inside the project`);
  if (!existsSync(file)) throw new Error(`${step.script} isn't there`);
  return steamDeps.run(file, steamStepArgs(step, run.first), root, step.kind === 'check', { [STEAM_UPLOAD.branchEnv]: run.branch });
}

function runPowerShell(file: string, args: string[], cwd: string, reads: boolean, env: Record<string, string>): Promise<{ code: number; output: string }> {
  return new Promise((done, fail) => {
    const child = spawn('powershell.exe', ['-NoProfile', '-File', file, ...args], {
      cwd,
      env: { ...process.env, ...env },
      // Only a check's output is read. A step that signs in gets the window itself.
      stdio: reads ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    });
    let output = '';
    const keep = (b: Buffer) => {
      process.stdout.write(b);
      output = (output + b.toString('utf8')).slice(-OUTPUT_KEPT);
    };
    child.stdout?.on('data', keep);
    child.stderr?.on('data', keep);
    child.once('error', fail);
    child.once('close', (code) => done({ code: code ?? 1, output }));
  });
}

interface Went {
  ok: boolean;
  note: string | null;
  buildId?: number | null;
}

/** A check's faults, as its own output says them: the end of it, short. */
const tail = (output: string) =>
  output
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(-4)
    .join('\n')
    .slice(0, 400);

async function doStep(run: SteamRun, step: SteamUploadStep, folder: string): Promise<Went> {
  const words = step.never.map((w) => fillSteamText(w, run));
  if (step.kind === 'check') {
    const { code, output } = await runScript(folder, step, run);
    if (code !== 0) return { ok: false, note: `It ended with ${code}.\n${tail(output)}` };
    const missing = step.says.map((t) => fillSteamText(t, run)).find((t) => !output.includes(t));
    if (missing) return { ok: false, note: `It didn't say "${missing}".\n${tail(output)}` };
    const bad = lineWith(output, words);
    return bad ? { ok: false, note: `It said: ${bad}` } : { ok: true, note: null };
  }

  // The package may have been made again while the steps before ran.
  const now = packagedBuild(folder, run.upload);
  if (now && now !== run.upload.build) return { ok: false, note: `The package is ${now} now, not ${run.upload.build}` };
  const logFolder = step.logs ? join(folder, step.logs) : null;
  const before = readLogs(logFolder);
  const { code } = await runScript(folder, step, run);
  const log = writtenSince(before, readLogs(logFolder));
  const buildId = step.kind === 'upload' && log ? steamBuildIdIn(log) : null;
  if (code !== 0) return { ok: false, note: `It ended with ${code}; the window shows why`, buildId };
  const bad = log ? lineWith(log, words) : null;
  if (bad) return { ok: false, note: `SteamPipe's log says: ${bad}`, buildId };
  if (!log && words.length) {
    // Nothing to check it by: the person at the window saw Steam's lines.
    const said = steamDeps.ask(`\nSteamPipe left no log to check. Did a line above say ${words.join(' or ')}? Type no if none did:`);
    if (!/^no?$/i.test(said)) return { ok: false, note: 'SteamPipe left no log, and nobody said its lines were fine', buildId };
  }
  if (step.kind !== 'upload' || buildId) return { ok: true, note: null, buildId };
  const typed = Number(steamDeps.ask("\nThe build ID isn't in SteamPipe's log. Type the number Steam showed (BuildID), or press Enter:"));
  return Number.isSafeInteger(typed) && typed > 0
    ? { ok: true, note: 'Build ID typed at the window', buildId: typed }
    : { ok: true, note: "Its build ID wasn't found: it's on Steamworks' Builds page", buildId: null };
}

/** `agentctl steam run <id>`, in the window. */
export async function runSteam(config: Config, id: string): Promise<number> {
  const { print, wait } = steamDeps;
  const say = async (what: Say, tries = 1): Promise<SteamRun> => {
    for (let n = 1; ; n++) {
      try {
        return (await post<SteamPcResponse>(config, '/steam/pc', { id, machine: config.machine, ...what }, 20_000)).run;
      } catch (e) {
        const status = e instanceof SendError ? e.status : undefined;
        if (n >= tries || (status && status < 500 && status !== 429)) throw e;
        await wait(5000 * n);
      }
    }
  };

  let run: SteamRun;
  try {
    run = await say({ do: 'take' }, 3);
  } catch (e) {
    print(`Nothing was run: ${(e as Error).message}`);
    return 1;
  }
  const u = run.upload;
  const count = steamRunSteps(run);
  print(`${u.name}: ${run.scope === 'upload' ? 'upload to Steam' : 'checks only, nothing is uploaded'}`);
  print(`Build ${u.build}, app ${run.appId}, depot ${u.depotId}, branch ${run.branch}`);
  if (run.scope === 'upload')
    print(run.first ? "Steam has no build yet, so this one goes live nowhere: you set it live on Steamworks' Builds page." : `It goes live on ${run.branch}.`);
  print('Steam asks for your sign-in here. It is never read, sent or kept by Agent Manager Delux.');

  const alive = setInterval(() => void say({ do: 'alive' }).catch(() => {}), STEAM_UPLOAD.aliveMs);
  // Closing the window ends it at once, rather than after minutes of silence. Windows gives a few seconds.
  const closed = () =>
    void say({ do: 'fail', error: `Its window on ${config.machine} was closed` })
      .catch(() => {})
      .finally(() => process.exit(1));
  process.once('SIGHUP', closed);
  try {
    const folder = folderFor(run, steamDeps.folders(run.game));
    print(`Folder: ${folder}`);
    const has = packagedBuild(folder, u);
    if (has && has !== u.build) throw new Error(`The package here is ${has}, and this run is for ${u.build}`);
    for (let i = 0; i < count; i++) {
      const step = u.steps[i]!;
      await say({ do: 'begin', step: i }, 3);
      print(`\n===== ${i + 1} of ${count}: ${step.title} =====`);
      let went: Went;
      try {
        went = await doStep(run, step, folder);
      } catch (e) {
        went = { ok: false, note: (e as Error).message };
      }
      if (went.buildId) print(`\nSteam build ID: ${went.buildId}`);
      run = await say({ do: 'end', step: i, ok: went.ok, note: went.note, buildId: went.buildId ?? null }, 6);
      if (!went.ok) {
        print(`\nStopped: ${step.title} failed. ${went.note ?? ''}`);
        return 1;
      }
    }
    print(
      run.scope === 'upload'
        ? `\nDone: ${u.build} is on Steam${run.buildId ? ` as build ${run.buildId}` : ''}.`
        : '\nDone: the checks passed. Nothing was uploaded.',
    );
    if (run.scope === 'upload' && run.first)
      print(`Next, in Steamworks: make the branch ${run.branch}, with a password, and set this build live on it. Never on default.`);
    return 0;
  } catch (e) {
    const why = (e as Error).message;
    print(`\nStopped: ${why}`);
    await say({ do: 'fail', error: why }, 3).catch(() => {});
    return 1;
  } finally {
    clearInterval(alive);
    process.removeListener('SIGHUP', closed);
  }
}

// ---- For agents ----

const USAGE = `Usage: agentctl steam [--game <name>] [--json]        how each game's Steam upload stands
       agentctl steam check --game <name>          runs its checks on its PC (only the person starts an upload)`;

export async function steamCommand(config: Config, positional: string[], flags: Record<string, string>): Promise<number> {
  const [what, id] = positional;
  if (what === 'run') {
    if (!id || !RUN_ID.test(id)) throw new UsageError('Usage: agentctl steam run <id> (the heartbeat starts it)');
    return runSteam(config, id);
  }
  const game = flags.game?.trim();
  if (what === 'check') {
    if (!game) throw new UsageError(USAGE);
    const { run } = await post<{ run: SteamRun }>(config, '/steam/checks', { game }, 20_000);
    const signs = run.upload.steps.slice(0, steamRunSteps(run)).filter((s) => s.kind !== 'check');
    console.log(`Asked ${run.upload.machine} to run the checks of ${run.upload.name}: a window opens there within a minute.`);
    if (signs.length)
      console.log(`${signs.map((s) => s.title).join(' and ')} waits for the person's Steam sign-in in that window. Never ask for it or type it.`);
    console.log(`See how it goes: agentctl steam --game "${run.game}"`);
    return 0;
  }
  if (what) throw new UsageError(USAGE);
  const { games } = await get<{ games: { game: string; branch: string; upload: SteamUpload; view: SteamUploadView }[] }>(config, '/steam/uploads');
  const shown = games.filter((g) => !game || g.game.toLowerCase() === game.toLowerCase());
  if ('json' in flags) {
    console.log(JSON.stringify(shown, null, 2));
    return 0;
  }
  if (!shown.length) console.log('No Steam upload is set up. The person does that on the Chat tab, or in Steam settings on the Releases tab.');
  for (const g of shown) {
    console.log(`${g.game}: ${g.upload.name}, ${g.view.build ?? 'no finished build yet'} from ${g.upload.machine} to ${g.branch}`);
    const run = g.view.runs[0];
    if (!run) {
      console.log('  Not run yet.');
      continue;
    }
    console.log(
      `  ${run.scope === 'upload' ? 'Upload' : 'Checks'} of ${run.upload.build}: ${run.state}${run.error ? `, ${run.error}` : ''}${run.buildId ? `, Steam build ${run.buildId}` : ''}`,
    );
    for (const [i, s] of run.steps.slice(0, steamRunSteps(run)).entries())
      console.log(`  ${i + 1}. ${run.upload.steps[i]!.title}: ${s.state}${s.note ? ` (${s.note.replace(/\n/g, ' / ')})` : ''}`);
    if (steamRunActive(run)) console.log('  Under way.');
  }
  return 0;
}
