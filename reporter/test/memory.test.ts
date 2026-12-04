import { describe, expect, it } from 'vitest';
import { memoryUses, programName, type ProcessMemory } from '../src/memory';
import { parseWindowsReading } from '../src/system';

const MB = 1024 * 1024;
const proc = (pid: number, ppid: number, name: string, ram: number, committed?: number): ProcessMemory => ({
  pid,
  ppid,
  name,
  ramBytes: ram * MB,
  ...(committed === undefined ? {} : { committedBytes: committed * MB }),
});
const session = (pid: number, name: string) => ({ pid, agentId: `pc/claude/${name}`, name, project: 'game' });

describe('memoryUses', () => {
  it('adds up each session with everything it started, and groups the other programs by name', () => {
    const procs = [
      proc(1, 0, 'Code.exe', 400, 700),
      proc(2, 1, 'Code.exe', 200, 300),
      // A session in VS Code: Claude Code, its shell, and a game build the shell started.
      proc(10, 1, 'claude.exe', 200, 500),
      proc(11, 10, 'powershell.exe', 80, 60),
      proc(12, 11, 'Game.exe', 2000, 2500),
      // Another session, started from the first one's shell: its own.
      proc(20, 11, 'claude.exe', 100, 450),
      proc(21, 20, 'node.exe', 30, 40),
      proc(30, 0, 'chrome.exe', 300, 350),
      proc(31, 30, 'chrome.exe', 100, 120),
    ];
    const uses = memoryUses(procs, [session(10, 'first'), session(20, 'second')]);
    expect(uses.map((u) => [u.kind, u.name, u.processes])).toEqual([
      ['session', 'first', 3],
      ['session', 'second', 2],
      ['app', 'Code', 2],
      ['app', 'chrome', 2],
    ]);
    expect(uses[0]).toMatchObject({ agentId: 'pc/claude/first', project: 'game', ramBytes: 2280 * MB, committedBytes: 3060 * MB });
    expect(uses[0]!.parts!.map((p) => p.name)).toEqual(['Game', 'claude', 'powershell']);
    expect(uses[2]).toMatchObject({ ramBytes: 600 * MB, committedBytes: 1000 * MB });
  });

  it("ignores a session whose PID now belongs to another program, and ranks by RAM where that's bigger", () => {
    const procs = [proc(10, 0, 'notepad.exe', 10, 5), proc(4, 0, 'Memory Compression', 800, 1), proc(5, 0, 'svchost.exe', 50, 100)];
    const uses = memoryUses(procs, [session(10, 'gone')]);
    expect(uses.map((u) => u.name)).toEqual(['Memory Compression', 'svchost', 'notepad']);
  });

  it('keeps the biggest programs and adds up the rest', () => {
    const procs = Array.from({ length: 20 }, (_, i) => proc(100 + i, 0, `app${i}`, 10 * (i + 1)));
    const uses = memoryUses(procs, []);
    expect(uses).toHaveLength(16);
    expect(uses[0]!.name).toBe('app19');
    expect(uses[15]).toEqual({ kind: 'rest', name: 'Everything else', processes: 5, ramBytes: 150 * MB });
  });

  it('survives a loop in the parent PIDs', () => {
    const uses = memoryUses([proc(1, 2, 'a', 1), proc(2, 1, 'b', 1)], []);
    expect(uses.map((u) => u.name).sort()).toEqual(['a', 'b']);
  });

  it('names programs without their path or .exe', () => {
    expect(programName('C:\\Program Files\\Foo\\Foo.EXE')).toBe('Foo');
    expect(programName('/usr/bin/node')).toBe('node');
    expect(programName('Memory Compression')).toBe('Memory Compression');
  });
});

describe('parseWindowsReading', () => {
  it('reads disks, the commit charge and the processes', () => {
    const out = [
      'disk\tC:\t1000\t400',
      'gpu\t12.5',
      'adapter\tSome GPU',
      'commit\t2048\t512',
      'proc\t10\t1\tclaude.exe\t1048576\t2097152',
      'proc\t4\t0\tMemory Compression\t5000\t',
      'proc\tbroken',
      '',
    ].join('\r\n');
    const r = parseWindowsReading(out);
    expect(r.disks).toEqual([{ name: 'C:', totalBytes: 1000, usedBytes: 600 }]);
    expect(r.gpu).toEqual({ percent: 13, names: ['Some GPU'] });
    expect(r.commit).toEqual({ limitBytes: 2048 * 1024, usedBytes: 1536 * 1024 });
    expect(r.procs).toEqual([
      { pid: 10, ppid: 1, name: 'claude.exe', ramBytes: 1048576, committedBytes: 2097152 },
      { pid: 4, ppid: 0, name: 'Memory Compression', ramBytes: 5000 },
    ]);
  });
});
