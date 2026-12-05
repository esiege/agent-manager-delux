// Games that make a new machine id for each build or install (pc-0dc004594da2, player-95c6…) show
// one PC as many machines. Ids whose sessions report the same hardware (CPU, GPU and memory) are
// one PC, so they get one name: the owner's nickname for it, else the PC's own name (sent by a game
// or by agentctl's heartbeat), else a short hardware label such as "RTX 3090 · Ryzen 9 5950X".

/** What a performance session says about the machine it ran on. */
export interface MachineHardware {
  machine: string;
  cpu: string | null;
  gpu: string | null;
  ramMb: number | null;
}

/** A PC that runs agentctl, as its heartbeat describes it. */
export interface KnownPc {
  machine: string;
  cpu: string;
  gpus: string[];
  ramMb: number;
}

/** pc-0dc004594da2, player-95c6600e4de6, or a bare hex id or GUID: an id a game made up, not a PC's own name. */
export function isGeneratedMachineId(id: string): boolean {
  return /^[a-z]{1,12}[-_][0-9a-f]{8,}$/i.test(id) || /^[0-9a-f]{12,}$/i.test(id) || /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id);
}

const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/\((r|tm|c)\)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** Memory rounded to whole GB: games and the OS report a few MB apart. */
const gb = (mb: number) => Math.round(mb / 1024);

function hardwareKey(cpu: string, gpu: string, ramMb: number): string {
  return `${norm(cpu)}|${norm(gpu)}|${gb(ramMb)}`;
}

/** "NVIDIA GeForce RTX 4060 Laptop GPU" → "RTX 4060 Laptop". */
export function shortGpu(gpu: string): string {
  return gpu
    .replace(/\((r|tm)\)/gi, '')
    .replace(/^\s*nvidia\s+(geforce\s+)?/i, '')
    .replace(/^\s*amd\s+/i, '')
    .replace(/\s+gpu\s*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** "13th Gen Intel(R) Core(TM) i7-13650HX" → "i7-13650HX"; "AMD Ryzen 9 5950X 16-Core Processor" → "Ryzen 9 5950X". */
export function shortCpu(cpu: string): string {
  return cpu
    .replace(/\((r|tm)\)/gi, '')
    .replace(/\s+@.*$/, '')
    .replace(/\s+cpu\b.*$/i, '')
    .replace(/\s+\d+-core processor\s*$/i, '')
    .replace(/\s+processor\s*$/i, '')
    .replace(/^\s*\d+(st|nd|rd|th) gen\s+/i, '')
    .replace(/^\s*(intel|amd)\s+/i, '')
    .replace(/^core\s+(?=i\d)/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

interface Hardware {
  cpu: string;
  gpu: string;
  ramMb: number;
}

/**
 * Names for the made-up machine ids that share their hardware with other ids or PCs, by id. Ids
 * with a nickname in `names`, and PCs' own names, keep theirs. `sessions` newest first: an id's
 * hardware is what it last reported.
 */
export function autoMachineNames(sessions: MachineHardware[], names: Record<string, string>, pcs: KnownPc[] = []): Record<string, string> {
  const partial = new Map<string, Partial<Hardware>>();
  for (const s of sessions) {
    const h = partial.get(s.machine) ?? {};
    if (!h.cpu && s.cpu?.trim()) h.cpu = s.cpu;
    if (!h.gpu && s.gpu?.trim()) h.gpu = s.gpu;
    if (!h.ramMb && s.ramMb) h.ramMb = s.ramMb;
    partial.set(s.machine, h);
  }

  const groups = new Map<string, { hardware: Hardware; ids: string[]; pcs: Set<string> }>();
  for (const [id, h] of partial) {
    if (!h.cpu || !h.gpu || !h.ramMb) continue;
    const key = hardwareKey(h.cpu, h.gpu, h.ramMb);
    const group = groups.get(key) ?? { hardware: h as Hardware, ids: [], pcs: new Set<string>() };
    group.ids.push(id);
    groups.set(key, group);
  }
  for (const pc of pcs) {
    for (const gpu of new Set(pc.gpus)) groups.get(hardwareKey(pc.cpu, gpu, pc.ramMb))?.pcs.add(pc.machine);
  }

  // Each group's label, with its memory added where two groups would read the same.
  const label = (h: Hardware) => [shortGpu(h.gpu), shortCpu(h.cpu)].filter(Boolean).join(' · ');
  const labelCount = new Map<string, number>();
  for (const g of groups.values()) labelCount.set(label(g.hardware), (labelCount.get(label(g.hardware)) ?? 0) + 1);
  const hardwareName = (h: Hardware) => (labelCount.get(label(h))! > 1 ? `${label(h)} · ${gb(h.ramMb)} GB` : label(h));

  const out: Record<string, string> = {};
  for (const g of groups.values()) {
    const nicknames = new Set<string>();
    const own = new Set<string>();
    for (const id of [...g.ids, ...g.pcs]) {
      if (names[id]) nicknames.add(names[id]);
      else if (!isGeneratedMachineId(id)) own.add(id);
    }
    const unnamed = g.ids.filter((id) => !names[id] && isGeneratedMachineId(id));
    // Two PCs with the same hardware (two names for it) can't tell their made-up ids apart:
    // those count as one machine, by their hardware.
    let name: string;
    if (own.size > 1 || nicknames.size > 1) name = hardwareName(g.hardware);
    else if (nicknames.size === 1) {
      name = [...nicknames][0]!;
      // The PC's own name joins its nickname too.
      for (const id of g.ids) if (!names[id] && own.has(id)) out[id] = name;
    } else if (own.size === 1) name = [...own][0]!;
    else name = hardwareName(g.hardware);
    for (const id of unnamed) out[id] = name;
  }
  return out;
}

/** A PC's hardware from its heartbeat, when the heartbeat had all of it. */
export function knownPc(pc: {
  machine: string;
  system?: { cpu?: { model?: string }; gpu?: { names?: string[] }; memory?: { totalBytes?: number } };
}): KnownPc | null {
  const cpu = pc.system?.cpu?.model?.trim();
  const gpus = (pc.system?.gpu?.names ?? []).filter((n) => n.trim());
  const bytes = pc.system?.memory?.totalBytes;
  if (!cpu || gpus.length === 0 || !bytes) return null;
  return { machine: pc.machine, cpu, gpus, ramMb: bytes / 1_048_576 };
}
