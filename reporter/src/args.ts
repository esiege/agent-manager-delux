// agentctl's command line: positional words, --flags with a value, switches without one.

export class UsageError extends Error {}

/**
 * Flags that take no value. Every flag read as `'name' in flags` belongs here: one that's missing
 * fails with "--name needs a value" when it comes last or before another flag.
 */
export const SWITCHES = new Set([
  'clear',
  'uncommitted',
  'allow-messages',
  'no-messages',
  'allow-approvals',
  'no-approvals',
  'auto-update',
  'no-auto-update',
  'usage-line',
  'no-usage-line',
  // What a self-update runs install with (selfupdate.ts).
  'after-update',
  'json',
  'screen',
  'idle',
  'running',
  'failed',
  'tests',
  'dry-run',
  // loop review <name> <id> --start
  'start',
  // loop set <name> --every 1h --asked
  'asked',
  // loop set <name> --lead --asked, --no-lead --asked
  'lead',
  'no-lead',
  // loop run <name> --wake
  'wake',
  // tasks estimate --order (what the heartbeat starts)
  'order',
  // tasks list --all
  'all',
  // tasks sync --quiet (what done and loop end start in the background)
  'quiet',
  // tests scan --force, tests catalog --undescribed
  'force',
  'undescribed',
  // connectors add ... --every-pc
  'every-pc',
]);

/** Flags that can be given more than once; every value is kept in `lists`. */
export const REPEATED = new Set(['check', 'screenshot', 'image', 'video', 'audio', 'question', 'choice', 'multi', 'rating', 'caption', 'link', 'skip', 'arg', 'machine']);

export interface ParsedArgs {
  positional: string[];
  flags: Record<string, string>;
  lists: Record<string, string[]>;
  /** Every repeated flag, in the order given (questions keep their order across kinds). */
  ordered: { name: string; value: string }[];
}

export function parseArgs(argv: string[]): ParsedArgs {
  const positional: string[] = [];
  const flags: Record<string, string> = {};
  const lists: Record<string, string[]> = {};
  const ordered: ParsedArgs['ordered'] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a.startsWith('--')) {
      const [name, inline] = a.slice(2).split('=', 2) as [string, string | undefined];
      if (SWITCHES.has(name) && inline === undefined) {
        flags[name] = 'true';
        continue;
      }
      const value = inline ?? argv[i + 1];
      if (value === undefined || (inline === undefined && value.startsWith('--'))) throw new UsageError(`--${name} needs a value`);
      flags[name] = value;
      if (REPEATED.has(name)) {
        (lists[name] ??= []).push(value);
        ordered.push({ name, value });
      }
      if (inline === undefined) i++;
    } else {
      positional.push(a);
    }
  }
  return { positional, flags, lists, ordered };
}
