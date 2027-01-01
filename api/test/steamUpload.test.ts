// Uploads to Steam from a PC: the profile, who may start what, and the real window code (reporter/src/steam.ts)
// against the real handlers, with stand-ins for the project's scripts.
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  OWNER_WRITE_HEADER,
  checkSteamConfig,
  lineWith,
  steamBuildIdIn,
  type SteamGameView,
  type SteamResponse,
  type SteamRun,
} from '@agent-manager-delux/shared';
import { hashSecret, newKeySecret, resetAuthState } from '../src/auth';
import { listSteam, saveSteamSettings } from '../src/handlers/steam';
import { startSteamChecks, startSteamUpload, steamBranchMade, steamPackaged, steamPackagesFor, steamPc, steamRunsFor, stopSteamUpload } from '../src/handlers/steamUpload';
import { guarded, type Ctx, type Handler, type Req } from '../src/http';
import { MemoryStore } from '../src/store/memory';
import { reportSteamPackages, runSteam, steamDeps } from '../../reporter/src/steam';
import type { Config } from '../../reporter/src/config';

const OWNER = 'owner@example.com';
const GAME = 'Vanworld/2';
const PC = 'Grokkenberg';
const BUILD = 'v0.46.0 test 2 (f53e2a2)';
const LOGS = 'Saved/SteamUpload/upload/output';
const PREVIEW_LOGS = 'Saved/SteamUpload/preview/output';
const UPLOAD = {
  name: 'Steam friends test',
  depotId: 5996491,
  machine: 'grokkenberg',
  package: 'Saved\\Release\\steamtest\\Windows',
  build: BUILD,
  steps: [
    { title: 'Epic check', kind: 'check', script: 'Scripts\\eos_check.ps1', args: ['-FriendsTest'], says: 'EOS_CHECK_OK' },
    {
      title: 'Package check',
      kind: 'check',
      script: 'Scripts/steam_upload.ps1',
      says: ['STEAM_UPLOAD_READY {build}', 'app {app}, depot {depot}, branch {branch}'],
    },
    { title: 'Dry run', kind: 'preview', script: 'Scripts/steam_upload.ps1', args: ['-Preview'], never: ['ERROR'], logs: PREVIEW_LOGS },
    { title: 'Upload', kind: 'upload', script: 'Scripts/steam_upload.ps1', args: ['-Upload'], firstArgs: ['-First'], never: ['ERROR'], logs: LOGS },
  ],
};
const CONFIG = { appId: 5996490, stagingBranch: 'friends-test', promotions: false, upload: UPLOAD };

let ctx: Ctx;
let clock: Date;
let config: Config;
const as = { owner: 'owner', pc: 'pc', nobody: 'nobody' } as const;

function call(handler: Handler, method: string, body?: unknown, who: keyof typeof as = 'owner') {
  const headers = new Headers({ host: 'manager.test', 'x-forwarded-proto': 'https' });
  if (who === 'owner') {
    headers.set('x-ms-client-principal', Buffer.from(JSON.stringify({ identityProvider: 'github', userDetails: OWNER })).toString('base64'));
    headers.set(OWNER_WRITE_HEADER, '1');
  }
  if (who === 'pc') headers.set('x-agent-manager-key', config.key);
  const req: Req = { method, url: 'https://manager.test/api/v1/x', headers, body: body === undefined ? '' : JSON.stringify(body) };
  return guarded(handler, () => {})(req, ctx);
}
const setUp = (c: unknown = CONFIG) => call(saveSteamSettings, 'POST', { game: GAME, config: c });
const look = async (): Promise<SteamGameView> => ((await call(listSteam, 'GET')).body as SteamResponse).games[0]!;
const begin = (scope = 'upload', first = true, build = BUILD) => call(startSteamUpload, 'POST', { game: GAME, scope, build, first });
const idOf = (res: { body?: unknown }) => (res.body as { run: SteamRun }).run.id;
const pc = (id: string, what: object, machine = PC) => call(steamPc, 'POST', { id, machine, ...what }, 'pc');

beforeEach(async () => {
  resetAuthState();
  clock = new Date('2026-12-31T12:00:00Z');
  ctx = { store: new MemoryStore(undefined, () => clock), now: () => clock, env: { OWNER_LOGINS: OWNER } };
  const { id, secret } = newKeySecret();
  await ctx.store.putKey({ id, name: PC, hash: hashSecret(secret), createdAt: clock.toISOString(), lastUsedAt: null, revokedAt: null });
  config = { url: 'https://manager.test', key: secret, machine: PC, messages: true };
  await ctx.store.putMachine({
    machine: PC,
    kind: 'claude-code',
    beatAt: clock.toISOString(),
    agentctl: { sha256: 'x', autoUpdate: true, messages: true },
  } as never);
});
afterEach(() => vi.unstubAllGlobals());

describe('the profile', () => {
  it('takes the upload with no SteamID and no key, and names the PC as the manager does', async () => {
    expect((await setUp()).status).toBe(200);
    const v = await look();
    expect(v.config).toMatchObject({ steamId: '', promotions: false, stagingBranch: 'friends-test' });
    expect(v.config.upload).toMatchObject({ machine: PC, package: 'Saved/Release/steamtest/Windows', hasBuild: false });
    expect(v.config.upload!.steps[0]).toMatchObject({ script: 'Scripts/eos_check.ps1', says: ['EOS_CHECK_OK'], firstArgs: [] });
    expect(v.upload).toMatchObject({ first: true, why: null, runs: [], branchToMake: null });
  });
  it('keeps the upload when a change leaves it out, and drops it on null', async () => {
    await setUp();
    const { upload: _, ...rest } = CONFIG;
    await setUp(rest);
    expect((await look()).config.upload!.name).toBe('Steam friends test');
    await setUp({ ...rest, upload: null });
    expect((await look()).upload).toBeNull();
  });
  it('refuses what could run something else, upload another build, or reach players', async () => {
    const step = (i: number, part: object) => ({ ...UPLOAD, steps: UPLOAD.steps.map((s, n) => (n === i ? { ...s, ...part } : s)) });
    const bad: unknown[] = [
      { ...UPLOAD, package: '..\\other' },
      { ...UPLOAD, package: 'C:/x' },
      { ...UPLOAD, build: 'v1"; calc' },
      { ...UPLOAD, depotId: 5996490 },
      { ...UPLOAD, steps: UPLOAD.steps.slice(0, 3) },
      { ...UPLOAD, steps: [...UPLOAD.steps].reverse() },
      step(0, { script: '../evil.ps1' }),
      step(0, { script: 'C:/evil.ps1' }),
      step(0, { script: 'Scripts/evil.exe' }),
      step(0, { args: ['-X; calc'] }),
      step(0, { args: ['$(calc)'] }),
      step(0, { says: [] }),
      step(1, { says: ['STEAM_UPLOAD_READY'] }),
      step(2, { says: ['fine'] }),
      step(2, { logs: '../x' }),
      step(0, { kind: 'other' }),
    ];
    for (const upload of bad) expect(checkSteamConfig({ ...CONFIG, upload }), JSON.stringify(upload).slice(0, 300)).toMatchObject({ ok: false });
    for (const stagingBranch of ['default', 'public']) expect((await setUp({ ...CONFIG, stagingBranch })).status).toBe(400);
    expect((await setUp({ ...CONFIG, promotions: true })).status).toBe(400);
    const res = await setUp({ ...CONFIG, upload: { ...UPLOAD, machine: 'other' } });
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).toContain('It knows Grokkenberg');
  });
});

describe('who may start what', () => {
  beforeEach(async () => {
    await setUp();
  });
  it('lets only the owner start an upload; an agent gets the checks, and no further', async () => {
    const body = { game: GAME, scope: 'upload', build: BUILD, first: true };
    expect((await call(startSteamUpload, 'POST', body, 'pc')).status).toBe(401);
    expect((await call(startSteamUpload, 'POST', body, 'nobody')).status).toBe(401);
    expect((await call(startSteamChecks, 'POST', { game: GAME }, 'nobody')).status).toBe(401);
    const res = await call(startSteamChecks, 'POST', { game: GAME, scope: 'upload' }, 'pc');
    const id = idOf(res);
    expect((res.body as { run: SteamRun }).run.scope).toBe('checks');
    await pc(id, { do: 'take' });
    for (const step of [0, 1, 2]) {
      expect((await pc(id, { do: 'begin', step })).status).toBe(200);
      await pc(id, { do: 'end', step, ok: true });
    }
    expect((await look()).upload!.runs[0]!.state).toBe('done');
    expect((await pc(id, { do: 'begin', step: 3 })).status).toBe(409);
    expect((await look()).upload!.first).toBe(true);
  });
  it('refuses the upload step even in the middle of a run of the checks', async () => {
    const id = idOf(await call(startSteamChecks, 'POST', { game: GAME }, 'pc'));
    await pc(id, { do: 'take' });
    expect((await pc(id, { do: 'begin', step: 3 })).status).toBe(403);
  });
  it('goes in order, for its own PC, one at a time', async () => {
    const id = idOf(await begin());
    expect((await begin()).status).toBe(409);
    expect(await steamRunsFor(ctx, 'other')).toEqual([]);
    expect(await steamRunsFor(ctx, PC)).toEqual([{ id, name: 'Steam friends test' }]);
    expect((await pc(id, { do: 'take' }, 'other')).status).toBe(404);
    expect((await pc(id, { do: 'take' })).status).toBe(200);
    expect((await pc(id, { do: 'take' })).status).toBe(409);
    expect(await steamRunsFor(ctx, PC)).toEqual([]);
    expect((await pc(id, { do: 'begin', step: 1 })).status).toBe(409);
    expect((await pc(id, { do: 'begin', step: 0 })).status).toBe(200);
  });
  it('starts only what the owner saw', async () => {
    expect((await begin('upload', false)).status).toBe(409);
    expect((await begin('upload', true, 'v0.46.0 test 1 (fba225a)')).status).toBe(409);
    clock = new Date(clock.getTime() + 60 * 60_000);
    expect(JSON.stringify((await begin()).body)).toContain("hasn't been heard from");
  });
  it('lapses when no window opens, and says so when one goes quiet', async () => {
    const id = idOf(await begin());
    clock = new Date(clock.getTime() + 11 * 60_000);
    expect(await steamRunsFor(ctx, PC)).toEqual([]);
    expect((await pc(id, { do: 'take' })).status).toBe(409);
    expect((await look()).upload!.runs[0]!).toMatchObject({ state: 'failed', error: expect.stringContaining("didn't open the window") });
  });
  it('stops before the next step, but not once the upload has begun, whose result is kept', async () => {
    const first = idOf(await begin());
    await pc(first, { do: 'take' });
    await pc(first, { do: 'begin', step: 0 });
    expect((await call(stopSteamUpload, 'POST', { game: GAME })).status).toBe(200);
    await pc(first, { do: 'end', step: 0, ok: true });
    expect((await pc(first, { do: 'begin', step: 1 })).status).toBe(409);
    expect((await look()).upload!.runs[0]!.state).toBe('stopped');

    const second = idOf(await begin());
    await pc(second, { do: 'take' });
    for (const step of [0, 1, 2]) {
      await pc(second, { do: 'begin', step });
      await pc(second, { do: 'end', step, ok: true });
    }
    await pc(second, { do: 'begin', step: 3 });
    expect((await call(stopSteamUpload, 'POST', { game: GAME })).status).toBe(409);
    clock = new Date(clock.getTime() + 4 * 60_000);
    expect((await look()).upload!.runs[0]!.error).toContain('may have gone through');
    expect((await pc(second, { do: 'end', step: 3, ok: true, buildId: 777 })).status).toBe(200);
    const v = (await look()).upload!;
    expect(v.runs[0]).toMatchObject({ state: 'done', buildId: 777 });
    expect(v).toMatchObject({ first: false, branchToMake: { run: second, buildId: 777 } });
    expect((await call(steamBranchMade, 'POST', { game: GAME, run: second }, 'pc')).status).toBe(401);
    expect((await call(steamBranchMade, 'POST', { game: GAME, run: second })).status).toBe(200);
    expect((await look()).upload!.branchToMake).toBeNull();
  });
});

it('reads build IDs and whole words in logs', () => {
  expect(steamBuildIdIn('[x]: Successfully finished AppID 480 build (BuildID 123)\nSuccessfully finished AppID 480 build (BuildID 456).')).toBe(456);
  expect(steamBuildIdIn('Building depot 481...')).toBeNull();
  expect(lineWith('ok\nERROR! Failed to commit', ['ERROR'])).toBe('ERROR! Failed to commit');
  expect(lineWith('TERRORS.pak\nERRORLEVEL\n0 errors', ['ERROR'])).toBeNull();
});

describe('the window on the PC', () => {
  let dir: string;
  let printed: string[];
  let answers: string[];
  const real = { ...steamDeps };
  const put = (path: string, text: string) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  };
  let calls: string[];
  let branches: string[];
  /** A script that has a branch of its own, whatever it's told. */
  let scriptBranch: string | null;
  let epicSays: { code: number; output: string };

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'am-steam-'));
    printed = [];
    answers = [];
    put('Saved/Release/steamtest/Windows/Game.exe', 'x');
    put('Saved/Release/steamtest/build.txt', `${BUILD}\r\n`);
    put('Scripts/eos_check.ps1', '');
    put('Scripts/steam_upload.ps1', '');
    epicSays = { code: 0, output: 'EOS_CHECK_OK' };
    scriptBranch = null;
    calls = [];
    branches = [];
    // What an earlier run left there isn't this run's.
    put(`${PREVIEW_LOGS}/app_build_5996490.log`, 'ERROR! from last week\r\n');
    put(`${LOGS}/app_build_5996490.log`, 'AppID 5996490 build (BuildID 1)\r\n');
    Object.assign(steamDeps, {
      print: (l = '') => printed.push(l),
      folders: () => [tmpdir(), dir],
      ask: () => answers.shift() ?? '',
      wait: async () => {},
      run: async (file: string, args: string[], cwd: string, reads: boolean, env: Record<string, string>) => {
        branches.push(env.STEAM_BRANCH!);
        const name = basename(file);
        calls.push([name, ...args].join(' '));
        // Only the checks' output is ever read.
        expect(reads).toBe(!args.some((a) => a === '-Preview' || a === '-Upload'));
        if (name === 'eos_check.ps1') return epicSays;
        const mode = args.includes('-Upload') ? 'upload' : args.includes('-Preview') ? 'preview' : null;
        if (!mode) return { code: 0, output: `STEAM_UPLOAD_READY ${BUILD}, 3.1 GB: app 5996490, depot 5996491, branch ${scriptBranch ?? env.STEAM_BRANCH}\r\n` };
        if (!existsSync(join(cwd, 'nolog.txt')))
          appendFileSync(
            join(cwd, mode === 'upload' ? LOGS : PREVIEW_LOGS, 'app_build_5996490.log'),
            mode === 'upload'
              ? 'Successfully finished AppID 5996490 build (BuildID 9001)\r\n'
              : existsSync(join(cwd, 'error.txt'))
                ? 'ERROR! No such depot\r\n'
                : 'Finished preview\r\n',
          );
        return { code: 0, output: '' };
      },
    });
    vi.stubGlobal('fetch', async (url: unknown, init: RequestInit) => {
      clock = new Date(clock.getTime() + 200);
      const res = await call(String(url).endsWith('/steam/packaged') ? steamPackaged : steamPc, 'POST', JSON.parse(String(init.body)), 'pc');
      return new Response(JSON.stringify(res.body), { status: res.status });
    });
    await setUp();
  });
  afterEach(() => {
    Object.assign(steamDeps, real);
    rmSync(dir, { recursive: true, force: true });
  });
  const latest = async () => (await look()).upload!.runs[0]!;

  it('runs the four steps, the first time with -First, and shows the build ID; the next time without', async () => {
    expect(await runSteam(config, idOf(await begin()))).toBe(0);
    expect(await latest()).toMatchObject({ state: 'done', first: true, buildId: 9001, error: null });
    expect(calls).toEqual(['eos_check.ps1 -FriendsTest', 'steam_upload.ps1', 'steam_upload.ps1 -Preview', 'steam_upload.ps1 -Upload -First']);
    expect(printed.join('\n')).toContain('make the branch friends-test');
    expect(await runSteam(config, idOf(await begin('upload', false)))).toBe(0);
    expect(calls.at(-1)).toBe('steam_upload.ps1 -Upload');
  });
  it('gives every script the branch, so changing it in the profile is enough', async () => {
    const { upload: _, ...rest } = CONFIG;
    await setUp({ ...rest, stagingBranch: 'beta' });
    expect(await runSteam(config, idOf(await begin()))).toBe(0);
    expect(branches).toEqual(['beta', 'beta', 'beta', 'beta']);
  });
  it('stops before the upload when the script goes by another branch', async () => {
    await setUp({ ...CONFIG, stagingBranch: 'beta' });
    scriptBranch = 'friends-test';
    expect(await runSteam(config, idOf(await begin()))).toBe(1);
    expect((await latest()).steps[1]).toMatchObject({ state: 'failed', note: expect.stringContaining('branch beta') });
    expect(calls).toHaveLength(2);
  });
  it('really sets it for PowerShell', async () => {
    if (process.platform !== 'win32') return;
    put('Scripts/say.ps1', 'Write-Output "branch $env:STEAM_BRANCH"');
    const { output } = await real.run(join(dir, 'Scripts/say.ps1'), [], dir, true, { STEAM_BRANCH: 'beta' });
    expect(output).toContain('branch beta');
  }, 20_000);
  it('stops at the first failure, and never gets to the upload', async () => {
    epicSays = { code: 1, output: 'EOS_CHECK_FAILED (1)' };
    expect(await runSteam(config, idOf(await begin()))).toBe(1);
    expect(await latest()).toMatchObject({
      state: 'failed',
      error: 'Epic check failed',
      steps: [{ state: 'failed', note: expect.stringContaining('EOS_CHECK_FAILED') }, { state: 'waiting' }, { state: 'waiting' }, { state: 'waiting' }],
    });
  });
  it("stops at an ERROR in the dry run's log", async () => {
    put('error.txt', '');
    expect(await runSteam(config, idOf(await begin()))).toBe(1);
    expect((await latest()).steps[2]).toMatchObject({ state: 'failed', note: "SteamPipe's log says: ERROR! No such depot" });
    expect(calls).toHaveLength(3);
  });
  it('refuses any build but the one named, before a script runs', async () => {
    put('Saved/Release/steamtest/build.txt', 'v0.46.0 test 1 (fba225a)');
    expect(await runSteam(config, idOf(await begin()))).toBe(1);
    expect((await latest()).error).toContain('test 1');
    expect(printed.join('\n')).not.toContain('=====');
  });
  it('takes the build from the finished package, with nothing typed', async () => {
    const NEXT = 'v0.46.5 test 5 (abc1234)';
    await setUp({ ...CONFIG, upload: { ...UPLOAD, build: '' } });
    expect((await look()).upload).toMatchObject({ build: null, builtAt: null });
    expect((await begin()).status).toBe(409);

    await reportSteamPackages(config, await steamPackagesFor(ctx, PC));
    expect((await look()).upload).toMatchObject({ build: BUILD, builtAt: expect.any(String) });
    const said = vi.spyOn(globalThis, 'fetch');
    await reportSteamPackages(config, await steamPackagesFor(ctx, PC));
    expect(said).not.toHaveBeenCalled();

    // A new package wins over a name typed long ago, and what was on the page before can't start it.
    await setUp();
    put('Saved/Release/steamtest/build.txt', NEXT);
    await reportSteamPackages(config, await steamPackagesFor(ctx, PC));
    expect((await look()).upload!.build).toBe(NEXT);
    expect((await begin()).status).toBe(409);
    const id = idOf(await begin('upload', true, NEXT));
    expect((await latest()).upload.build).toBe(NEXT);

    // Packaged again after the start: the run is still for the build that was confirmed.
    put('Saved/Release/steamtest/build.txt', 'v0.46.6 (def5678)');
    expect(await runSteam(config, id)).toBe(1);
    expect((await latest()).error).toContain('v0.46.6');
  });
  it('takes a package only from the PC and folder of the profile, with a key', async () => {
    const body = { game: GAME, machine: PC, package: 'Saved/Release/steamtest/Windows', build: 'v9 (abc)', builtAt: clock.toISOString() };
    expect((await call(steamPackaged, 'POST', body, 'nobody')).status).toBe(401);
    expect((await call(steamPackaged, 'POST', { ...body, machine: 'other' }, 'pc')).status).toBe(409);
    expect((await call(steamPackaged, 'POST', { ...body, package: 'Saved/Other' }, 'pc')).status).toBe(409);
    expect((await call(steamPackaged, 'POST', { ...body, build: 'v1"; calc' }, 'pc')).status).toBe(400);
    expect((await look()).upload!.build).toBe(BUILD);
    expect(await steamPackagesFor(ctx, 'other')).toEqual([]);
  });
  it('asks at the window when SteamPipe leaves no log, and takes silence as a no', async () => {
    put('nolog.txt', '');
    expect(await runSteam(config, idOf(await begin()))).toBe(1);
    expect((await latest()).steps[2]!.state).toBe('failed');
    answers = ['no', 'no', '9002'];
    expect(await runSteam(config, idOf(await begin()))).toBe(0);
    expect(await latest()).toMatchObject({ state: 'done', buildId: 9002 });
  });
  it.skipIf(process.platform !== 'win32')("runs the project's PowerShell and reads what a check says", { timeout: 60_000 }, async () => {
    put('Scripts/eos_check.ps1', 'param([switch]$FriendsTest)\nif ($FriendsTest) { Write-Host "EOS_CHECK_OK" }');
    Object.assign(steamDeps, { run: real.run });
    // The second script is empty here, so it stops there: the first one's word was read.
    expect(await runSteam(config, idOf(await call(startSteamChecks, 'POST', { game: GAME }, 'pc')))).toBe(1);
    expect((await latest()).steps.map((s) => s.state)).toEqual(['ok', 'failed', 'waiting', 'waiting']);
  });
  it('runs only the checks for an agent', async () => {
    expect(await runSteam(config, idOf(await call(startSteamChecks, 'POST', { game: GAME }, 'pc')))).toBe(0);
    expect(calls).toHaveLength(3);
    expect(await latest()).toMatchObject({ scope: 'checks', state: 'done', buildId: null });
  });
});
