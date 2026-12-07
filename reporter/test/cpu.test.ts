import { describe, expect, it } from 'vitest';
import { cpuReading, cpuUses, parseCpuTime, type ProcessCpu } from '../src/cpu';
import { parsePs, parseWindowsReading } from '../src/system';

const proc = (pid: number, ppid: number, name: string, cpuMs: number): ProcessCpu => ({ pid, ppid, name, cpuMs });
const session = (pid: number, name: string) => ({ pid, agentId: `pc/claude/${name}`, name, project: 'game' });
/** 4 cores over 60 s: 240 s of CPU time in all. */
const cores = (busyMs: number, totalMs = 240_000) => ({ totalMs, idleMs: totalMs - busyMs });

describe('cpuUses', () => {
  it('shares out the CPU time used since the last reading: sessions with what they started, then programs', () => {
    const before = [
      proc(0, 0, 'System Idle Process', 1_000_000),
      proc(1, 0, 'Code.exe', 50_000),
      proc(10, 1, 'claude.exe', 10_000),
      proc(11, 10, 'powershell.exe', 1_000),
      proc(30, 0, 'chrome.exe', 5_000),
      proc(40, 0, 'notepad.exe', 100),
    ];
    const now = [
      proc(0, 0, 'System Idle Process', 1_200_000),
      proc(1, 0, 'Code.exe', 74_000),
      proc(10, 1, 'claude.exe', 22_000),
      proc(11, 10, 'powershell.exe', 1_000),
      // A build the session's shell started since: all its time is new.
      proc(12, 11, 'node.exe', 36_000),
      proc(30, 0, 'chrome.exe', 17_000),
      proc(40, 0, 'notepad.exe', 100),
    ];
    const r = cpuUses(cpuReading(before, cores(0), 0), cpuReading(now, cores(120_000, 480_000), 60_000), now, [session(10, 'first')]);
    expect(r!.span).toEqual({ seconds: 60, percent: 50 });
    expect(r!.uses).toEqual([
      {
        kind: 'session',
        name: 'first',
        agentId: 'pc/claude/first',
        project: 'game',
        processes: 3,
        percent: 20,
        parts: [
          { name: 'node', processes: 1, percent: 15 },
          { name: 'claude', processes: 1, percent: 5 },
        ],
      },
      { kind: 'app', name: 'Code', processes: 1, percent: 10 },
      { kind: 'app', name: 'chrome', processes: 1, percent: 5 },
      // Notepad used nothing: it goes in with the rest.
      { kind: 'rest', name: 'Everything else', processes: 1, percent: 0 },
    ]);
  });

  it('counts a PID used again by a new program as new', () => {
    const before = cpuReading([proc(5, 0, 'node.exe', 90_000)], cores(0), 0);
    const now = [proc(5, 0, 'node.exe', 24_000)];
    const r = cpuUses(before, cpuReading(now, cores(24_000, 480_000), 60_000), now, []);
    expect(r!.uses[0]).toEqual({ kind: 'app', name: 'node', processes: 1, percent: 10 });
  });

  it('says nothing over readings too close together', () => {
    const procs = [proc(1, 0, 'a', 10)];
    expect(cpuUses(cpuReading(procs, cores(0), 0), cpuReading(procs, cores(0, 240_100), 1000), procs, [])).toBeNull();
  });
});

describe('parseCpuTime', () => {
  it("reads ps's CPU times on Linux and macOS", () => {
    expect(parseCpuTime('00:01:02')).toBe(62_000);
    expect(parseCpuTime('1-00:00:01')).toBe(86_401_000);
    expect(parseCpuTime('0:01.25')).toBe(1250);
    expect(parseCpuTime('12:00')).toBe(720_000);
    expect(parseCpuTime('-')).toBeUndefined();
  });
});

describe('process lists', () => {
  it("reads Windows' CPU times in 100 ns", () => {
    const r = parseWindowsReading('proc\t10\t1\tclaude.exe\t1048576\t2097152\t123450000\nproc\t4\t0\tSystem\t5000\t\t\n');
    expect(r.procs.map((p) => p.cpuMs)).toEqual([12_345, undefined]);
  });

  it("reads ps's columns, with spaces in the program's name", () => {
    expect(parsePs('  101     1  2048 00:00:05 /usr/bin/some app\n')).toEqual([{ pid: 101, ppid: 1, ramBytes: 2048 * 1024, name: '/usr/bin/some app', cpuMs: 5000 }]);
  });
});
