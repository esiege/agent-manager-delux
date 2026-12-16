// The Bottlenecks tab: reports you run when you want one. Each goes through what the manager knows
// (questions waiting on you, locks, loops' time, idle runs, tasks, tests, agents) for a window of
// days, puts each place time goes in hours, and names the largest as the bottleneck. With a Claude
// key set on the Chat tab, Claude reads the findings and says what to do about it.

export const BOTTLENECK_KINDS = ['you', 'locks', 'loop-step', 'idle', 'tasks', 'tests', 'agents'] as const;
export type BottleneckKind = (typeof BOTTLENECK_KINDS)[number];

export const BOTTLENECK_KIND_LABEL: Record<BottleneckKind, string> = {
  you: 'Waiting on you',
  locks: 'Waiting for locks',
  'loop-step': 'A slow step',
  idle: 'Nothing to do',
  tasks: 'Stuck tasks',
  tests: 'Failing tests',
  agents: 'Agents stopped on a prompt',
};

/** One place development's time goes, sized in hours over the report's window. */
export interface BottleneckFinding {
  id: string;
  kind: BottleneckKind;
  /** One line: "12 questions waited 31 hours for an answer". */
  title: string;
  /** What's behind it, a line each. */
  details: string[];
  /** Hours lost (or spent, for a step) over the window: what findings are ranked by. */
  hours: number;
  /** The project it's about, when one. */
  project: string | null;
  /** Where to look: a path on this site. */
  link: string | null;
}

export interface BottleneckReport {
  id: string;
  createdAt: string;
  by: string;
  /** The window, in days, and the project it was run for (null: all). */
  days: number;
  project: string | null;
  /** Largest first. */
  findings: BottleneckFinding[];
  /** Claude's read of the findings: the bottleneck, and what to do. Null without a key, or when it failed. */
  summary: string | null;
  summaryFailed: string | null;
  /** What it looked at, for "based on". */
  looked: { loops: number; runs: number; feedback: number; lockJobs: number; tasks: number; testRuns: number; agents: number };
}

export interface BottleneckReportsResponse {
  now: string;
  reports: BottleneckReport[];
  /** Projects a report can be run for. */
  projects: string[];
  canSummarize: boolean;
}

export const BOTTLENECK_REPORTS_KEPT = 30;
export const BOTTLENECK_WINDOWS = [1, 3, 7, 14, 30] as const;
