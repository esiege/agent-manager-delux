// What `agentctl loop run` prints about the loop's cadence: the one in force, at every run, and
// what to do when it changed or the runs come late. The person's cadence (set on the Loops tab, or
// by asking an agent: loop set --asked) is the one in force: an agent's --every doesn't change it.

import { cadenceFlag, formatCadence, loopEverySeconds, type Loop, type LoopRunResponse } from '@agent-manager-delux/shared';

/** A gap as a cadence reads, to the minute: "59 min", "1 h 58 min". */
const gapText = (seconds: number) => formatCadence(Math.max(60, Math.round(seconds / 60) * 60));

export function cadenceNotice(loop: Pick<Loop, 'name' | 'cadenceSeconds' | 'cadenceBy' | 'cadenceChange'> & Pick<Partial<Loop>, 'idleSlow'>, late?: LoopRunResponse['cadenceLate']): string {
  const quoted = `"${loop.name}"`;
  const seconds = loop.cadenceSeconds;
  if (!seconds) return `Cadence: not given yet, so the Loops tab can't show its timer. Say how often it runs:\n  agentctl loop set ${quoted} --every <5m|30m|1h|1d>`;
  const every = formatCadence(seconds);
  const flag = cadenceFlag(seconds);
  const now = loopEverySeconds(loop)!;
  if (now !== seconds) return `Cadence: every ${every} (${seconds} s), slowed to every ${formatCadence(now)} while it has nothing to do: schedule the next run ${formatCadence(now)} after this one, and every ${every} again as soon as a run has work.`;
  const lines = [
    loop.cadenceBy === 'owner' || loop.cadenceBy === 'auto'
      ? `Cadence: every ${every} (${seconds} s), ${loop.cadenceBy === 'auto' ? 'set on the Loops tab to follow how long its runs take' : 'set by the person'}. ` +
        `It overrides any interval in the loop's own prompt, skill or schedule: schedule the next run ${every} after this one.`
      : `Cadence: every ${every} (${seconds} s), as this loop's runs give it.`,
  ];
  const change = loop.cadenceChange && loop.cadenceChange.seconds === seconds ? loop.cadenceChange : null;
  const step = change?.steps[change.steps.length - 1]?.step;
  if (late) {
    lines.push(
      `LATE: this run came ${gapText(late.gapSeconds)} after the last one, not ${every}${late.runs && late.runs > 1 ? ` (${late.runs} runs in a row)` : ''}: ` +
        `the schedule that wakes this session didn't change. Cancel it and make one for every ${every} now (a fixed interval, not a wait you pick), then confirm:\n  agentctl loop set ${quoted} --every ${flag}`,
    );
  } else if (step === 'asked' || step === 'seen') {
    lines.push(
      `It changed${change!.fromSeconds ? ` from every ${formatCadence(change!.fromSeconds)}` : ''}: if the schedule that wakes this session isn't every ${every} yet, cancel it and make one for every ${every} now, ` +
        `and change --every to ${flag} (or drop it) where the loop's runs start it. Then confirm:\n  agentctl loop set ${quoted} --every ${flag}`,
    );
  }
  return lines.join('\n');
}
