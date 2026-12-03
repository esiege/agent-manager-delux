// How busy this PC is, for the heartbeat (daemon.ts): CPU and memory from Node, disks and GPU
// from the system. On Windows one PowerShell call reads the fixed drives and the GPU engines
// (the busiest engine, as Task Manager shows it); nvidia-smi adds the video memory when it's there.
// Anything that can't be read is left out: this never stops a heartbeat.

import { execFile } from 'node:child_process';
import { statfsSync } from 'node:fs';
import { cpus, freemem, totalmem } from 'node:os';
import type { SystemUsage } from '@agent-manager-delux/shared';

const CPU_SAMPLE_MS = 1000;

function run(file: string, args: string[], timeout = 20_000): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { encoding: 'utf8', windowsHide: true, timeout }, (err, stdout) => (err ? reject(err) : resolve(stdout)));
  });
}

function cpuTimes() {
  let idle = 0;
  let total = 0;
  for (const c of cpus()) {
    const t = c.times;
    idle += t.idle;
    total += t.user + t.nice + t.sys + t.idle + t.irq;
  }
  return { idle, total };
}

/** CPU use over a one-second sample, 0 to 100. */
async function cpuPercent(): Promise<number> {
  const a = cpuTimes();
  await new Promise((r) => setTimeout(r, CPU_SAMPLE_MS));
  const b = cpuTimes();
  const total = b.total - a.total;
  return total > 0 ? Math.round((1 - (b.idle - a.idle) / total) * 1000) / 10 : 0;
}

type Disk = SystemUsage['disks'][number];
type Gpu = NonNullable<SystemUsage['gpu']>;

// Fixed drives, then the busiest GPU engine (summed over processes, per adapter and engine), then the adapters' names.
const WINDOWS_SCRIPT = [
  "Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' | ForEach-Object { \"disk`t$($_.DeviceID)`t$($_.Size)`t$($_.FreeSpace)\" }",
  '$e = @{}',
  "try { Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUEngine -Property Name,UtilizationPercentage -ErrorAction Stop | ForEach-Object { $k = $_.Name -replace '^pid_\\d+_', ''; $e[$k] += [double]$_.UtilizationPercentage }; \"gpu`t$(($e.Values | Measure-Object -Maximum).Maximum)\" } catch {}",
  'Get-CimInstance Win32_VideoController | ForEach-Object { "adapter`t$($_.Name)" }',
].join('; ');

async function windowsDisksAndGpu(): Promise<{ disks: Disk[]; gpu: Gpu | null }> {
  const out = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_SCRIPT]);
  const disks: Disk[] = [];
  let percent: number | null = null;
  const names: string[] = [];
  for (const line of out.split(/\r?\n/)) {
    const [kind, a, b, c] = line.split('\t');
    if (kind === 'disk' && a && Number(b) > 0) {
      const total = Number(b);
      disks.push({ name: a, totalBytes: total, usedBytes: Math.max(0, total - (Number(c) || 0)) });
    } else if (kind === 'gpu' && a !== undefined && a !== '') {
      percent = Math.min(100, Math.round(Number(a)));
    } else if (kind === 'adapter' && a && !/^Microsoft (Basic|Remote)/i.test(a)) {
      names.push(a.trim());
    }
  }
  return { disks, gpu: names.length || percent !== null ? { percent, names } : null };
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

/** Measures this PC now. Takes a second or two. */
export async function measureSystem(): Promise<SystemUsage> {
  const [percent, win, nv] = await Promise.all([
    cpuPercent(),
    process.platform === 'win32' ? windowsDisksAndGpu().catch(() => null) : Promise.resolve(null),
    nvidia(),
  ]);
  const list = cpus();
  const usage: SystemUsage = {
    at: new Date().toISOString(),
    cpu: { percent, cores: list.length, model: (list[0]?.model ?? '').trim() },
    memory: { usedBytes: totalmem() - freemem(), totalBytes: totalmem() },
    disks: process.platform === 'win32' ? (win?.disks ?? []) : unixDisks(),
  };
  const gpu = mergeGpu(win?.gpu ?? null, nv);
  if (gpu) usage.gpu = gpu;
  return usage;
}
