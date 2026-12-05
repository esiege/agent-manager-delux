import { describe, expect, it } from 'vitest';
import { autoMachineNames, isGeneratedMachineId, knownPc, shortCpu, shortGpu, type MachineHardware } from '../src/machineGroups';

const LAPTOP = { cpu: '13th Gen Intel(R) Core(TM) i7-13650HX', gpu: 'NVIDIA GeForce RTX 4060 Laptop GPU', ramMb: 16003 };
const DESKTOP = { cpu: 'AMD Ryzen 9 5950X 16-Core Processor', gpu: 'NVIDIA GeForce RTX 3090', ramMb: 65449 };
const OLD_PC = { cpu: 'Intel(R) Core(TM) i7-5930K CPU @ 3.50GHz', gpu: 'NVIDIA GeForce RTX 3060', ramMb: 32675 };
const on = (machine: string, hw: Omit<MachineHardware, 'machine'>): MachineHardware => ({ machine, ...hw });

describe('autoMachineNames', () => {
  it('counts the ids a game made up for one PC under the name the PC sent', () => {
    const sessions = [
      on('grokkenchudshrimp', LAPTOP),
      on('pc-07d19b804695', LAPTOP),
      on('player-95c6600e4de6', { ...LAPTOP, ramMb: 16010 }),
      on('chudmaester', OLD_PC),
      on('pc-c466c12c4be4', OLD_PC),
    ];
    expect(autoMachineNames(sessions, {})).toEqual({
      'pc-07d19b804695': 'grokkenchudshrimp',
      'player-95c6600e4de6': 'grokkenchudshrimp',
      'pc-c466c12c4be4': 'chudmaester',
    });
  });

  it('names a PC by its hardware when nothing sent its name, from what each id last reported', () => {
    const sessions = [on('pc-78390f574ad7', { ...DESKTOP, gpu: null }), on('pc-78390f574ad7', DESKTOP), on('pc-0dc004594da2', DESKTOP)];
    expect(autoMachineNames(sessions, {})).toEqual({
      'pc-78390f574ad7': 'RTX 3090 · Ryzen 9 5950X',
      'pc-0dc004594da2': 'RTX 3090 · Ryzen 9 5950X',
    });
  });

  it('adds the memory when two PCs would read the same', () => {
    const names = autoMachineNames([on('pc-aaaaaaaaaaaa', DESKTOP), on('pc-bbbbbbbbbbbb', { ...DESKTOP, ramMb: 32768 })], {});
    expect(names).toEqual({ 'pc-aaaaaaaaaaaa': 'RTX 3090 · Ryzen 9 5950X · 64 GB', 'pc-bbbbbbbbbbbb': 'RTX 3090 · Ryzen 9 5950X · 32 GB' });
  });

  it("keeps the owner's nicknames, and gives one to the rest of that PC's ids", () => {
    const sessions = [on('grokkenchudshrimp', LAPTOP), on('pc-07d19b804695', LAPTOP), on('pc-9e2afdb049a7', LAPTOP)];
    expect(autoMachineNames(sessions, { 'pc-07d19b804695': 'laptop' })).toEqual({ grokkenchudshrimp: 'laptop', 'pc-9e2afdb049a7': 'laptop' });
  });

  it('takes the name of a PC that runs agentctl with the same hardware', () => {
    const pc = knownPc({
      machine: 'chudtower',
      system: { cpu: { model: DESKTOP.cpu }, gpu: { names: ['Intel(R) UHD Graphics', DESKTOP.gpu] }, memory: { totalBytes: 65449 * 1_048_576 } },
    });
    expect(autoMachineNames([on('pc-0dc004594da2', DESKTOP)], {}, [pc!])).toEqual({ 'pc-0dc004594da2': 'chudtower' });
  });

  it('keeps two PCs with the same hardware apart, and their made-up ids together by hardware', () => {
    const sessions = [on('alice-laptop', LAPTOP), on('bob-laptop', LAPTOP), on('pc-07d19b804695', LAPTOP)];
    expect(autoMachineNames(sessions, {})).toEqual({ 'pc-07d19b804695': 'RTX 4060 Laptop · i7-13650HX' });
  });

  it('leaves ids alone that sent no hardware, or are named already', () => {
    expect(autoMachineNames([on('pc-07d19b804695', { cpu: null, gpu: null, ramMb: null }), on('studio', DESKTOP)], {})).toEqual({});
  });
});

describe('machine id helpers', () => {
  it('tells made-up ids from PC names', () => {
    expect(['pc-0dc004594da2', 'player-95c6600e4de6', '0dc004594da2ab', '0b9c1c1e-6f0a-4c56-9a53-2f8f4d1f7a10'].map(isGeneratedMachineId)).toEqual([
      true,
      true,
      true,
      true,
    ]);
    expect(['grokkenchudshrimp', 'chudmaester', 'pc-studio', 'DESKTOP-4FJ2K9L'].map(isGeneratedMachineId)).toEqual([false, false, false, false]);
  });

  it('shortens hardware names', () => {
    expect([LAPTOP, DESKTOP, OLD_PC].map((h) => `${shortGpu(h.gpu)} · ${shortCpu(h.cpu)}`)).toEqual([
      'RTX 4060 Laptop · i7-13650HX',
      'RTX 3090 · Ryzen 9 5950X',
      'RTX 3060 · i7-5930K',
    ]);
    expect(shortGpu('AMD Radeon RX 7900 XTX')).toBe('Radeon RX 7900 XTX');
    expect(shortCpu('Apple M2 Pro')).toBe('Apple M2 Pro');
  });
});
