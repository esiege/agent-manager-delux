// How busy this PC is, for the heartbeat (daemon.ts): CPU and memory from Node, disks and GPU
// from the system. On Windows one PowerShell call reads the fixed drives, the GPU engines (the
// busiest engine, as Task Manager shows it), the commit charge and every process's memory and CPU
// time; nvidia-smi adds the video memory when it's there. Elsewhere ps gives the processes. What
// uses the memory is worked out in memory.ts, and what used the CPU since the beat before in
// cpu.ts. Anything that can't be read is left out: this never stops a heartbeat.

import { execFile } from 'node:child_process';
import { statfsSync } from 'node:fs';
import { cpus, freemem, totalmem } from 'node:os';
import type { SystemUsage } from '@agent-manager-delux/shared';
import { cpuReading, cpuUses, parseCpuTime, type CpuReading } from './cpu';
import { memoryUses, type ProcessMemory, type SessionProcess } from './memory';

const CPU_SAMPLE_MS = 1000;

function run(file: string, args: string[], timeout = 20_000): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { encoding: 'utf8', windowsHide: true, timeout }, (err, stdout) => (err ? reject(err) : resolve(stdout)));
  });
}

/** The time every core has had, busy and idle, in ms, and the idle part of it. */
function cpuTimes() {
  let idleMs = 0;
  let totalMs = 0;
  for (const c of cpus()) {
    const t = c.times;
    idleMs += t.idle;
    totalMs += t.user + t.nice + t.sys + t.idle + t.irq;
  }
  return { idleMs, totalMs };
}

/** CPU use over a one-second sample, 0 to 100. */
async function cpuPercent(): Promise<number> {
  const a = cpuTimes();
  await new Promise((r) => setTimeout(r, CPU_SAMPLE_MS));
  const b = cpuTimes();
  const total = b.totalMs - a.totalMs;
  return total > 0 ? Math.round((1 - (b.idleMs - a.idleMs) / total) * 1000) / 10 : 0;
}

type Disk = SystemUsage['disks'][number];
type Gpu = NonNullable<SystemUsage['gpu']>;
type Commit = NonNullable<SystemUsage['memory']['commit']>;

// Fixed drives, then the busiest GPU engine (summed over processes, per adapter and engine), then
// the adapters' names, the commit charge (in KB), and each process's working set, private bytes
// and CPU time (kernel and user, in 100 ns).
const WINDOWS_SCRIPT = [
  "Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' | ForEach-Object { \"disk`t$($_.DeviceID)`t$($_.Size)`t$($_.FreeSpace)\" }",
  '$e = @{}',
  "try { Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUEngine -Property Name,UtilizationPercentage -ErrorAction Stop | ForEach-Object { $k = $_.Name -replace '^pid_\\d+_', ''; $e[$k] += [double]$_.UtilizationPercentage }; \"gpu`t$(($e.Values | Measure-Object -Maximum).Maximum)\" } catch {}",
  'Get-CimInstance Win32_VideoController | ForEach-Object { "adapter`t$($_.Name)" }',
  'Get-CimInstance Win32_OperatingSystem -Property TotalVirtualMemorySize,FreeVirtualMemory | ForEach-Object { "commit`t$($_.TotalVirtualMemorySize)`t$($_.FreeVirtualMemory)" }',
  'Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,Name,WorkingSetSize,PrivatePageCount,KernelModeTime,UserModeTime | ForEach-Object { "proc`t$($_.ProcessId)`t$($_.ParentProcessId)`t$($_.Name)`t$($_.WorkingSetSize)`t$($_.PrivatePageCount)`t$($_.KernelModeTime + $_.UserModeTime)" }',
].join('; ');

interface WindowsReading {
  disks: Disk[];
  gpu: Gpu | null;
  commit: Commit | null;
  procs: ProcessMemory[];
}

/** Reads WINDOWS_SCRIPT's output. */
export function parseWindowsReading(out: string): WindowsReading {
  const disks: Disk[] = [];
  let percent: number | null = null;
  const names: string[] = [];
  let commit: Commit | null = null;
  const procs: ProcessMemory[] = [];
  for (const line of out.split(/\r?\n/)) {
    const [kind, a, b, c, d, e, f] = line.split('\t');
    if (kind === 'disk' && a && Number(b) > 0) {
      const total = Number(b);
      disks.push({ name: a, totalBytes: total, usedBytes: Math.max(0, total - (Number(c) || 0)) });
    } else if (kind === 'gpu' && a !== undefined && a !== '') {
      percent = Math.min(100, Math.round(Number(a)));
    } else if (kind === 'adapter' && a && !/^Microsoft (Basic|Remote)/i.test(a)) {
      names.push(a.trim());
    } else if (kind === 'commit' && Number(a) > 0) {
      const limitBytes = Number(a) * 1024;
      commit = { limitBytes, usedBytes: Math.max(0, limitBytes - (Number(b) || 0) * 1024) };
    } else if (kind === 'proc' && a && c) {
      const ramBytes = Number(d);
      const committedBytes = Number(e);
      const cpu = Number(f);
      if (!Number.isFinite(ramBytes)) continue;
      procs.push({
        pid: Number(a),
        ppid: Number(b) || 0,
        name: c,
        ramBytes,
        ...(Number.isFinite(committedBytes) && e !== '' ? { committedBytes } : {}),
        ...(f && Number.isFinite(cpu) ? { cpuMs: cpu / 10_000 } : {}),
      });
    }
  }
  return { disks, gpu: names.length || percent !== null ? { percent, names } : null, commit, procs };
}

async function windowsReading(): Promise<WindowsReading> {
  return parseWindowsReading(await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_SCRIPT]));
}

/** Reads ps's pid, ppid, rss, time and comm (macOS and Linux). */
export function parsePs(out: string): ProcessMemory[] {
  const procs: ProcessMemory[] = [];
  for (const line of out.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.+)$/.exec(line);
    if (!m) continue;
    const cpuMs = parseCpuTime(m[4]!);
    procs.push({ pid: Number(m[1]), ppid: Number(m[2]), ramBytes: Number(m[3]) * 1024, name: m[5]!.trim(), ...(cpuMs === undefined ? {} : { cpuMs }) });
  }
  return procs;
}

/** Every process's resident memory and CPU time, from ps (macOS and Linux). */
async function unixProcesses(): Promise<ProcessMemory[]> {
  return parsePs(await run('ps', ['-A', '-o', 'pid=,ppid=,rss=,time=,comm='], 10_000));
}

function unixDisks(): Disk[] {
  const roots = process.platform === 'darwin' ? ['/System/Volumes/Data'] : ['/'];
  const disks: Disk[] = [];
  for (const root of roots) {
    try {
      const s = statfsSync(root);
      const total = s.blocks * s.bsize;
      if (total > 0) disks.push({ name: root, totalBytes: total, usedBytes: Math.max(0, total - s.bavail * s.bsize) });
    } catch {
      // Not there.
    }
  }
  return disks;
}

/** NVIDIA GPUs from nvidia-smi: names, use and video memory. Null without one. */
async function nvidia(): Promise<Gpu | null> {
  try {
    const out = await run('nvidia-smi', ['--query-gpu=name,utilization.gpu,memory.used,memory.total', '--format=csv,noheader,nounits'], 5000);
    const gpus = out
      .split(/\r?\n/)
      .map((l) => l.split(',').map((x) => x.trim()))
      .filter((p) => p[0]);
    if (!gpus.length) return null;
    const mib = (s: string | undefined) => (Number(s) || 0) * 1024 * 1024;
    return {
      names: gpus.map((g) => g[0]!),
      percent: Math.max(...gpus.map((g) => Number(g[1]) || 0)),
      memUsedBytes: gpus.reduce((n, g) => n + mib(g[2]), 0),
      memTotalBytes: gpus.reduce((n, g) => n + mib(g[3]), 0),
    };
  } catch {
    return null;
  }
}

/** Puts what Windows and nvidia-smi say together: the higher use, every name once, the video memory. */
function mergeGpu(win: Gpu | null, nv: Gpu | null): Gpu | null {
  if (!win) return nv;
  if (!nv) return win;
  const percent = win.percent === null ? nv.percent : Math.max(win.percent, nv.percent ?? 0);
  return { ...nv, percent, names: [...new Set([...nv.names, ...win.names])] };
}

/** The last reading of the processes' CPU time: the next heartbeat's breakdown is since this one. */
let lastCpu: CpuReading | null = null;

/** Measures this PC now, and what each of these sessions uses. Takes a second or two. */
export async function measureSystem(sessions: SessionProcess[] = []): Promise<SystemUsage> {
  const windows = process.platform === 'win32';
  const [percent, win, nv, unixProcs] = await Promise.all([
    cpuPercent(),
    windows ? windowsReading().catch(() => null) : Promise.resolve(null),
    nvidia(),
    windows ? Promise.resolve([]) : unixProcesses().catch(() => []),
  ]);
  const list = cpus();
  const usage: SystemUsage = {
    at: new Date().toISOString(),
    cpu: { percent, cores: list.length, model: (list[0]?.model ?? '').trim() },
    memory: { usedBytes: totalmem() - freemem(), totalBytes: totalmem() },
    disks: windows ? (win?.disks ?? []) : unixDisks(),
  };
  if (win?.commit) usage.memory.commit = win.commit;
  const procs = windows ? (win?.procs ?? []) : unixProcs;
  // The cores' times right after the process list, so both readings cover the same span.
  if (procs.some((p) => p.cpuMs !== undefined)) {
    const reading = cpuReading(procs, cpuTimes());
    const since = lastCpu && cpuUses(lastCpu, reading, procs, sessions);
    if (since) {
      usage.cpu.span = since.span;
      if (since.uses.length) usage.cpu.uses = since.uses;
    }
    lastCpu = reading;
  }
  const uses = memoryUses(procs, sessions);
  if (uses.length) usage.memory.uses = uses;
  const gpu = mergeGpu(win?.gpu ?? null, nv);
  if (gpu) usage.gpu = gpu;
  return usage;
}
