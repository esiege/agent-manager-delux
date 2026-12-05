// Machine names as games' data shows them: the owner's nicknames, and for the made-up ids a game
// sent from a PC that sent others (a new id each build or install), the one name that PC goes by.

import { PERF_MAX_DAYS, autoMachineNames, knownPc, type KnownPc } from '@agent-manager-delux/shared';
import type { Ctx } from './http';

/** Nicknames, plus the names ids that share their hardware with another id or PC count under. */
export async function machineNamesFor(ctx: Ctx): Promise<Record<string, string>> {
  const since = new Date(ctx.now().getTime() - PERF_MAX_DAYS * 86_400_000).toISOString();
  const [names, hardware, machines] = await Promise.all([ctx.store.getMachineNames(), ctx.store.listPerfHardware(since), ctx.store.listMachines()]);
  const pcs = machines.map(knownPc).filter((pc): pc is KnownPc => pc !== null);
  return { ...autoMachineNames(hardware, names, pcs), ...names };
}
