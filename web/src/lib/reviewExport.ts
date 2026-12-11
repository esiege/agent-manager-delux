// An export of the Reporting tab's numbers for an outside review: one file, Markdown or JSON, that an
// agent with no access to Agent Manager Delux can read cold and answer. It starts from an objective
// (what the person wants looked at), which picks the sections, the detail and the question; says
// what the manager is and what's wanted back; explains every number; then gives them. Pure, so it's
// testable.
//
// Tokens only, never money, as everywhere in the manager: the reviewer is asked to answer in tokens
// and hours too. Tokens leave cache reads out; cache reads are their own column, and count at
// CACHE_READ_FACTOR only where a ballpark of cost is wanted (loops, the manager's own tokens), as on
// the Reporting tab. Free text (stories, titles, prompts, instructions) has secrets masked.

import {
  CACHE_READ_FACTOR,
  LIMITS,
  WORK_GROUP_LABEL,
  WORK_TYPE_INFO,
  formatCadence,
  loopFindings,
  loopStatusTotals,
  maskSecrets,
  totalTokens,
  wholeRunUsage,
  withoutMoney,
  workType,
  type LoopRun,
  type LoopView,
  type ReportingResponse,
  type TaskSummary,
  type WorkGroup,
} from '@agent-manager-delux/shared';
import { buildLoopCosts, type LoopCosts } from './loopCosts';
import { buildReport, lookup, managerByFeature, MAX_TURN_HOURS, type Report } from './reporting';
import { loopName } from './taskLoops';
import { leadHoursOf, taskKind, taskMetrics } from './taskMetrics';

export type ExportObjective = 'health' | 'loops' | 'models' | 'tokens' | 'delivery';
export type ExportDetail = 'summary' | 'detailed' | 'full';
export type ExportSectionId = 'work' | 'projects' | 'models' | 'stories' | 'loops' | 'tasks' | 'manager' | 'activity';
export type ExportFormat = 'markdown' | 'json';

/** The sections the person can pick. The overview is always in. */
export const EXPORT_SECTIONS: readonly { id: ExportSectionId; label: string; description: string }[] = [
  { id: 'work', label: 'Kind of work', description: 'Hours, requests, finished work and tokens by kind of work' },
  { id: 'projects', label: 'Projects', description: 'Hours and tokens per project' },
  { id: 'models', label: 'Models', description: 'Tokens per model, and what loops got done on each' },
  { id: 'stories', label: 'Stories', description: 'Where the time and tokens went, story by story' },
  { id: 'loops', label: 'Loops', description: "Each loop's runs, tokens, tasks, flags and findings" },
  { id: 'tasks', label: 'Tasks', description: 'Tasks added and done, lead and cycle times, the open backlog' },
  { id: 'manager', label: 'Delux overhead', description: 'The tokens spent only on reporting to Agent Manager Delux' },
  { id: 'activity', label: 'Finished work and requests', description: 'Each report of finished work; with Everything, each request too' },
];

export const EXPORT_DETAILS: readonly { id: ExportDetail; label: string; description: string }[] = [
  { id: 'summary', label: 'Summary', description: 'Totals and the top 10 rows of each breakdown: the smallest file.' },
  { id: 'detailed', label: 'Detailed', description: "Up to 50 rows of each breakdown, and each loop's flags, findings and time by status." },
  { id: 'full', label: 'Everything', description: "Every row, and the raw records: each loop's runs and instructions, each task, each request." },
];

export interface ExportObjectiveInfo {
  id: ExportObjective;
  label: string;
  description: string;
  /** What it turns on: the person can change all of it after. */
  sections: ExportSectionId[];
  detail: ExportDetail;
  /** What the reviewer is asked, to start with. */
  ask: string;
}

export const EXPORT_OBJECTIVES: readonly ExportObjectiveInfo[] = [
  {
    id: 'health',
    label: 'Overall health check',
    description: 'A second opinion on everything: what pays off, what to change first',
    sections: ['work', 'projects', 'models', 'stories', 'loops', 'tasks', 'manager'],
    detail: 'detailed',
    ask:
      "Give us an outside read on how our agents are doing overall. Where do the agents' time and tokens go, and does that pay off in finished work and closed tasks? " +
      "What looks wasteful, stuck or out of line, and what's going well that we should keep? Rank what you'd change by how much it would save or gain.",
  },
  {
    id: 'loops',
    label: 'Loop optimization',
    description: 'Make the loops cheaper and more productive, loop by loop',
    sections: ['loops', 'models', 'tasks', 'manager'],
    detail: 'full',
    ask:
      'Help us make our loops cheaper and more productive. For each loop that matters, is it getting work done for what it uses (tokens per work run, per task closed, per finished work)? ' +
      'Look at idle runs, time spent Locked, Waiting or orienting, tokens spent between runs and in sub-agents, cache writes, and the overhead of reporting. ' +
      'Is each cadence right for how often the loop finds work? Where the instructions are included, say what you would change in them. Start with the loops that matter most.',
  },
  {
    id: 'models',
    label: 'Model comparison',
    description: 'Which model gets more done for its tokens, on which work',
    sections: ['models', 'work', 'loops', 'tasks'],
    detail: 'detailed',
    ask:
      'Compare the models our agents ran on. Per model: tokens, cache reads, the mix of input, output and cache writes, and for loops, tokens per work run, per task closed and per finished work. ' +
      'Which model gets more done for its tokens, and on which kinds of work? Say what confounds the comparison (different loops, projects, periods or efforts) and how sure you are. ' +
      'Where a loop switched models in the range, compare it before and after.',
  },
  {
    id: 'tokens',
    label: 'Token usage',
    description: 'Where the tokens go, and how to use fewer for the same work',
    sections: ['work', 'projects', 'models', 'stories', 'loops', 'manager'],
    detail: 'detailed',
    ask:
      'Tell us where our tokens go and how to use fewer without getting less done. Break it down by project, kind of work, story, loop and model; ' +
      'look at cache reads against tokens, cache writes, and the overhead of Agent Manager Delux itself. Point at the biggest spenders and say whether what they produced justifies them.',
  },
  {
    id: 'delivery',
    label: 'Delivery and throughput',
    description: 'How much gets done, how fast, and where work stalls',
    sections: ['work', 'projects', 'stories', 'loops', 'tasks', 'activity'],
    detail: 'detailed',
    ask:
      'Tell us how much is getting done, and how fast. Look at tasks added and done, lead and cycle times, the open backlog and its age, finished work, ' +
      'and hours and tokens per task closed, by project, kind of work and loop. Where is work piling up or stalling, and what would speed it up?',
  },
];

export const objectiveInfo = (id: ExportObjective): ExportObjectiveInfo => EXPORT_OBJECTIVES.find((o) => o.id === id) ?? EXPORT_OBJECTIVES[0]!;

/** What the person says about the setup, to start with: they can rewrite it, and the modal keeps theirs. */
export const DEFAULT_BACKGROUND =
  'Agent Manager Delux is a dashboard one person uses to run Claude Code agents on a few PCs, each agent working in one of their projects (games, and the tools around them). ' +
  "Agents report to it through a small command-line tool, agentctl: what they're working on (their story) and its kind of work, when each request starts and ends, " +
  'the tokens each request used, and the finished work they commit. Many agents are loops: a session that runs the same instructions on a schedule ' +
  '(every few minutes to once a day), taking tasks off a task board, building, testing and committing. This export is a snapshot of those numbers, for an outside review.';

const INTRO =
  "You're reviewing the numbers of a team of AI coding agents, as an outside second opinion. You can't ask questions, see the code or see the dashboard: " +
  'everything you have is in this file. The person who runs the agents wrote the background and the question; the rest is generated from the data, ' +
  'with "How to read the numbers" saying what each figure means. Your answer will be handed to a Claude Code agent that works on these projects, to act on.';

const REPLY_FORMAT = [
  'Answer in Markdown, for the person and for the agent they will hand it to:',
  '1. **Summary**: three to five sentences.',
  '2. **Findings**: each with the numbers behind it (quote them, and name the section they come from) and how sure you are.',
  '3. **Recommendations**, the biggest effect first: what to change and where (a loop\'s instructions, cadence or model, the task board, a habit), what it should save or gain, and how a later export would show it worked.',
  "4. **Gaps**: what this export didn't have that would have settled a question.",
  "Talk in tokens and hours, not money: don't turn tokens into prices.",
].join('\n');

export interface ExportOptions {
  objective: ExportObjective;
  detail: ExportDetail;
  sections: readonly ExportSectionId[];
  /** The range, ms: from (exclusive) to (inclusive). */
  from: number;
  to: number;
  /** null for every project. */
  project: string | null;
  background: string;
  ask: string;
  /** Put the prompts' text in the list of requests (Everything only). */
  prompts: boolean;
  /** When the file is made, ms. */
  generatedAt: number;
}

export interface ExportInput {
  /** GET /api/v1/reporting, covering at least the range. */
  data: ReportingResponse;
  /** null when they couldn't be loaded: their sections say so. */
  loops: readonly LoopView[] | null;
  tasks: readonly TaskSummary[] | null;
}

export type Cell = string | number | boolean | null;

export interface ExportColumn {
  key: string;
  label: string;
}

export interface ExportTable {
  title: string;
  about?: string;
  columns: ExportColumn[];
  rows: Record<string, Cell>[];
  /** Rows there were in all: more than rows.length when the detail cut them. */
  total: number;
}

export interface ExportFact {
  label: string;
  value: Cell;
  note?: string;
}

export interface ExportSection {
  id: 'overview' | ExportSectionId;
  title: string;
  about: string;
  facts: ExportFact[];
  tables: ExportTable[];
  /** Long text, such as a loop's instructions. */
  texts: { title: string; body: string }[];
  notes: string[];
}

export interface ExportDoc {
  format: 'agent-manager-delux/review-export';
  version: 1;
  title: string;
  scope: {
    generatedAt: string;
    from: string;
    to: string;
    days: number;
    /** The exporter's offset from UTC, which rows by day and week start in: "+01:00". */
    utcOffset: string;
    project: string | null;
    objective: string;
    detail: string;
    sections: string[];
  };
  forTheReviewer: string;
  background: string;
  ask: string;
  replyFormat: string;
  glossary: { term: string; meaning: string }[];
  caveats: string[];
  sections: ExportSection[];
}

const DAY_MS = 86_400_000;
/** Rows per breakdown at each detail. */
const ROWS: Record<ExportDetail, number> = { summary: 10, detailed: 50, full: Infinity };
/** Reports of finished work listed at each detail. */
const RESULT_ROWS: Record<ExportDetail, number> = { summary: 25, detailed: 200, full: Infinity };
/** No table goes past this, whatever the detail: the file has to stay readable. */
const MAX_ROWS = 5000;
/** A prompt's text is cut to this in the list of requests. */
const PROMPT_CHARS = 300;

const r1 = (n: number) => Math.round(n * 10) / 10;
const r2 = (n: number) => Math.round(n * 100) / 100;
const int = (n: number) => Math.round(n);
/** A share in percent, one decimal; null without a whole. */
const pct = (part: number, whole: number): number | null => (whole > 0 ? r1((part / whole) * 100) : null);
const ratio = (a: number, b: number, round: (n: number) => number = int): number | null => (b > 0 ? round(a / b) : null);
/** Free text for a cell: one line, secrets masked. */
const line = (s: string | null | undefined): string | null => (s ? maskSecrets(s).replace(/\s+/g, ' ').trim() || null : null);
/** A time for a row: to the minute, UTC. */
const when = (ms: number) => `${new Date(ms).toISOString().slice(0, 16)}Z`;
const shaOf = (url: string | null) => /\/commits?\/([0-9a-f]{7,64})/i.exec(url ?? '')?.[1]?.slice(0, 7) ?? null;

type Col<T> = [key: string, label: string, value: (row: T) => Cell];

function table<T>(title: string, rows: readonly T[], cols: Col<T>[], limit = Infinity, about?: string): ExportTable {
  const n = Math.min(limit, MAX_ROWS);
  return {
    title,
    ...(about ? { about } : {}),
    columns: cols.map(([key, label]) => ({ key, label })),
    rows: rows.slice(0, n).map((r) => Object.fromEntries(cols.map(([key, , value]) => [key, value(r)]))),
    total: rows.length,
  };
}

function section(id: ExportSection['id'], title: string, about: string, parts: Partial<Omit<ExportSection, 'id' | 'title' | 'about'>> = {}): ExportSection {
  return { id, title, about, facts: [], tables: [], texts: [], notes: [], ...parts };
}

/**
 * The data cut to the range: requests clipped to it, token and finished-work reports inside it, and
 * `now` at its end. buildReport then counts the range as it counts the Reporting tab's period.
 */
export function sliceRange(data: ReportingResponse, from: number, to: number): ReportingResponse {
  const fromIso = new Date(from).toISOString();
  const toIso = new Date(to).toISOString();
  const lastSeen = new Map(data.agents.map((a) => [a.id, Date.parse(a.lastSeen)]));
  const inRange = (at: string) => {
    const ms = Date.parse(at);
    return ms > from && ms <= to;
  };
  const turns = data.turns.flatMap((t) => {
    const start = Date.parse(t.startedAt);
    // One still going counts until its agent went silent, as buildReport counts it.
    const end = t.endedAt ? Date.parse(t.endedAt) : (lastSeen.get(t.agentId) ?? to);
    if (start >= to || end <= from) return [];
    return [{ ...t, startedAt: start < from ? fromIso : t.startedAt, endedAt: t.endedAt && end > to ? toIso : t.endedAt }];
  });
  return {
    ...data,
    now: toIso,
    days: (to - from) / DAY_MS,
    turns,
    usage: data.usage.filter((u) => inRange(u.at)),
    results: data.results.filter((r) => inRange(r.at)),
  };
}

interface Parts {
  input: number;
  output: number;
  cacheWrite: number;
  cacheRead: number;
}
const partsTokens = (p: Parts) => p.input + p.output + p.cacheWrite;

/** Tokens by part, all models and per model, for the reports kept. */
function tokenParts(data: ReportingResponse, keep: (agentId: string) => boolean) {
  const all: Parts = { input: 0, output: 0, cacheWrite: 0, cacheRead: 0 };
  const models = new Map<string, Parts & { model: string; reports: number }>();
  for (const u of data.usage) {
    if (!keep(u.agentId)) continue;
    for (const m of u.usage) {
      let row = models.get(m.model);
      if (!row) models.set(m.model, (row = { model: m.model, reports: 0, input: 0, output: 0, cacheWrite: 0, cacheRead: 0 }));
      row.reports += 1;
      for (const p of [row, all]) {
        p.input += m.input;
        p.output += m.output;
        p.cacheWrite += m.cacheWrite;
        p.cacheRead += m.cacheRead;
      }
    }
  }
  return { all, models: [...models.values()].sort((a, b) => partsTokens(b) - partsTokens(a)) };
}

interface Ctx {
  opts: ExportOptions;
  limit: number;
  data: ReportingResponse;
  report: Report;
  costs: LoopCosts | null;
  loops: readonly LoopView[] | null;
  tasks: TaskSummary[] | null;
  look: ReturnType<typeof lookup>;
  keep: (agentId: string) => boolean;
  parts: ReturnType<typeof tokenParts>;
}

function overview(c: Ctx): ExportSection {
  const t = c.report.totals;
  const g = c.report.byGroup;
  const sessions = new Set(c.data.turns.filter((x) => c.keep(x.agentId)).map((x) => c.look.root(x.agentId)?.id ?? x.agentId)).size;
  const facts: ExportFact[] = [
    { label: 'Sessions with requests', value: sessions },
    { label: 'Agent time (hours)', value: r2(t.hours), note: 'sessions work side by side, so this can pass the hours in the range' },
    ...(['technical', 'non-technical', 'other'] as WorkGroup[]).map((k) => ({
      label: `${WORK_GROUP_LABEL[k]} work (hours)`,
      value: r2(g[k]),
      note: `${pct(g[k], t.hours) ?? 0}% of agent time`,
    })),
    { label: 'Requests', value: t.requests },
    { label: 'Finish rate (%)', value: pct(t.finished, t.ended), note: `${t.finished} finished of ${t.ended} that ended` },
    { label: 'Reports of finished work', value: t.results },
    { label: 'Tokens (cache reads left out)', value: int(t.tokens) },
    { label: 'Input tokens', value: int(c.parts.all.input) },
    { label: 'Output tokens', value: int(c.parts.all.output) },
    { label: 'Cache write tokens', value: int(c.parts.all.cacheWrite) },
    { label: 'Cache reads', value: int(t.cacheReads), note: `${ratio(t.cacheReads, t.tokens, r1) ?? '–'} for every token` },
    { label: 'Tokens per agent hour', value: ratio(t.tokens, t.hours) },
    { label: 'Tokens per report of finished work', value: ratio(t.tokens, t.results) },
  ];
  if (c.costs) {
    const ran = c.costs.loops.length;
    facts.push(
      { label: 'Loops that ran', value: ran },
      { label: "Loops' share of all tokens, ballpark (%)", value: pct(c.costs.total.spend.tokens, c.costs.all.tokens), note: 'their sessions and sub-agents, cache reads at a tenth' },
    );
  }
  const overTime = table(`Per ${c.report.bucket}`, c.report.byDay, [
    ['period', c.report.bucket === 'minute' || c.report.bucket === 'hour' ? 'Starts (UTC)' : 'Starts (local date)', (d) => (d.day.includes('T') ? when(Date.parse(d.day)) : d.day)],
    ['technical_hours', 'Technical h', (d) => r2(d.technical)],
    ['non_technical_hours', 'Non-technical h', (d) => r2(d['non-technical'])],
    ['other_hours', 'Other h', (d) => r2(d.other)],
    ['tokens', 'Tokens', (d) => int(d.tokens)],
    ['cache_reads', 'Cache reads', (d) => int(d.cacheReads)],
  ], Infinity, 'Hours go by when the requests started; tokens by when they were reported.');
  return section('overview', 'Overview', 'The whole range at a glance: agent time, requests, finished work and tokens, then the same over time.', {
    facts,
    tables: [overTime],
    notes: c.report.noUsage ? ['No token counts arrived in the range: the PCs may be on an agentctl too old to send them.'] : [],
  });
}

function work(c: Ctx): ExportSection {
  const t = c.report.totals;
  const bySource = { agent: 0, words: 0, kind: 0 };
  for (const s of c.report.stories) bySource[s.source] += s.hours;
  const sorted = bySource.agent + bySource.words + bySource.kind;
  return section('work', 'Kind of work', 'Where the time and tokens went by the kind of work, and what came of it.', {
    facts: [
      { label: 'Hours whose kind the session named (%)', value: pct(bySource.agent, sorted) },
      { label: 'Hours sorted by the words of the story or prompt (%)', value: pct(bySource.words, sorted) },
      { label: 'Hours guessed from the kind of agent (%)', value: pct(bySource.kind, sorted) },
    ],
    tables: [
      table('By kind of work', c.report.byType, [
        ['kind', 'Kind of work', (r) => r.label],
        ['group', 'Group', (r) => WORK_GROUP_LABEL[r.group]],
        ['hours', 'Hours', (r) => r2(r.hours)],
        ['hours_pct', 'Share of hours %', (r) => pct(r.hours, t.hours)],
        ['requests', 'Requests', (r) => r.requests],
        ['finish_rate_pct', 'Finish rate %', (r) => pct(r.finished, r.ended)],
        ['finished_work', 'Finished work', (r) => r.results],
        ['tokens', 'Tokens', (r) => int(r.tokens)],
        ['tokens_pct', 'Share of tokens %', (r) => pct(r.tokens, t.tokens)],
        ['cache_reads', 'Cache reads', (r) => int(r.cacheReads)],
        ['tokens_per_hour', 'Tokens per hour', (r) => ratio(r.tokens, r.hours)],
      ]),
    ],
  });
}

function projects(c: Ctx): ExportSection {
  const t = c.report.totals;
  return section('projects', 'Projects', 'Hours and tokens per project, most hours first.', {
    tables: [
      table('By project', c.report.byProject, [
        ['project', 'Project', (p) => p.project],
        ['hours', 'Hours', (p) => r2(p.hours)],
        ['technical_hours', 'Technical h', (p) => r2(p.technical)],
        ['non_technical_hours', 'Non-technical h', (p) => r2(p['non-technical'])],
        ['other_hours', 'Other h', (p) => r2(p.other)],
        ['tokens', 'Tokens', (p) => int(p.tokens)],
        ['tokens_pct', 'Share of tokens %', (p) => pct(p.tokens, t.tokens)],
        ['cache_reads', 'Cache reads', (p) => int(p.cacheReads)],
        ['reads_per_token', 'Cache reads per token', (p) => ratio(p.cacheReads, p.tokens, r1)],
      ], c.limit),
    ],
  });
}

/** A loop's numbers for a model or effort: what it did and used. */
function loopStatCols<T extends { runs: number; idleRuns: number; workHours: number; tasks: number; results: number; spend: { tokens: number } }>(): Col<T>[] {
  return [
    ['runs', 'Runs', (s) => s.runs],
    ['idle_runs', 'Idle runs', (s) => s.idleRuns],
    ['work_hours', 'Work hours', (s) => r2(s.workHours)],
    ['tasks_closed', 'Tasks closed', (s) => s.tasks],
    ['finished_work', 'Finished work', (s) => s.results],
    ['tokens_ballpark', 'Tokens (ballpark)', (s) => int(s.spend.tokens)],
    ['per_work_run', 'Per work run', (s) => ratio(s.spend.tokens, s.runs - s.idleRuns)],
    ['per_task', 'Per task closed', (s) => ratio(s.spend.tokens, s.tasks)],
    ['per_finished_work', 'Per finished work', (s) => ratio(s.spend.tokens, s.results)],
  ];
}

function models(c: Ctx): ExportSection {
  const all = partsTokens(c.parts.all);
  const tables = [
    table('Tokens by model', c.parts.models, [
      ['model', 'Model', (m) => m.model],
      ['reports', 'Reports', (m) => m.reports],
      ['input', 'Input', (m) => int(m.input)],
      ['output', 'Output', (m) => int(m.output)],
      ['cache_writes', 'Cache writes', (m) => int(m.cacheWrite)],
      ['tokens', 'Tokens', (m) => int(partsTokens(m))],
      ['tokens_pct', 'Share of tokens %', (m) => pct(partsTokens(m), all)],
      ['output_pct', 'Output share of its tokens %', (m) => pct(m.output, partsTokens(m))],
      ['cache_reads', 'Cache reads', (m) => int(m.cacheRead)],
      ['reads_per_token', 'Cache reads per token', (m) => ratio(m.cacheRead, partsTokens(m), r1)],
    ], Infinity, "Every session's tokens, sub-agents' included, by the model that answered. A report is one request's tokens on one model."),
  ];
  const notes = [
    "A session's time and requests aren't split by model: compare models by tokens, and for loops by what got done per token.",
    'Loops differ in what they do: a model that ran the heavy loops looks dearer per run. Compare a loop with itself on two models where you can.',
  ];
  if (c.costs) {
    tables.push(
      table('What loops got done, by the model their session ran on', c.costs.models, [['model', 'Model', (m) => m.model], ['loops', 'Loops', (m) => m.loops], ...loopStatCols<(typeof c.costs.models)[number]>()], Infinity,
        "Each loop's tokens (ballpark), runs and tasks, by the model its session was on at the time. Sub-agents count for their loop, whatever model they ran on."),
    );
    if (c.opts.detail !== 'summary') {
      const rows = c.costs.loops.flatMap((l) => l.byModel.map((m) => ({ ...m, loop: l.name, project: l.project })));
      tables.push(
        table('Each loop, by model and effort', rows, [['loop', 'Loop', (r) => r.loop], ['project', 'Project', (r) => r.project], ['model', 'Model', (r) => r.model], ['effort', 'Effort', (r) => r.effort], ...loopStatCols<(typeof rows)[number]>()], c.limit * 3,
          'A loop shows on more than one row when its model or effort changed in the range: the fairest comparison.'),
      );
    }
  } else notes.push("The loops couldn't be loaded, so what loops got done per model is missing.");
  return section('models', 'Models', 'Tokens per model, and what the loops got done on each.', { tables, notes });
}

function stories(c: Ctx): ExportSection {
  const sourceText = { agent: 'named', words: 'by its words', kind: 'guessed' } as const;
  return section('stories', 'Stories', `Where the time went, story by story, most hours first. A request counts for ${MAX_TURN_HOURS} hours at most.`, {
    tables: [
      table('By story', c.report.stories, [
        ['story', 'Story', (s) => (s.noStory ? `(no story) ${line(s.story)}` : line(s.story))],
        ['project', 'Project', (s) => s.project],
        ['kind', 'Kind of work', (s) => WORK_TYPE_INFO[s.type].label],
        ['kind_from', 'Kind from', (s) => sourceText[s.source]],
        ['hours', 'Hours', (s) => r2(s.hours)],
        ['requests', 'Requests', (s) => s.requests],
        ['tokens', 'Tokens', (s) => int(s.tokens)],
      ], c.opts.detail === 'summary' ? 15 : c.limit),
    ],
  });
}

/** What each of the Reporting tab's loop flags (LoopFlag.key) is about. */
const FLAG_ABOUT: Record<string, string> = {
  idle: 'Idle runs',
  between: 'Tokens between runs',
  subagents: 'Sub-agents',
  'subagent-model': "Sub-agents' model",
  'settings-model': 'Model setting',
  writes: 'Cache writes',
  nothing: 'Nothing done',
};

const runEnd = (r: LoopRun) => (r.endedAt ? Date.parse(r.endedAt) : null);
const runMinutes = (r: LoopRun) => (r.endedAt ? Math.max(0, (Date.parse(r.endedAt) - Date.parse(r.startedAt)) / 60_000) : null);

function loops(c: Ctx): ExportSection {
  if (!c.costs || !c.loops) return section('loops', 'Loops', 'Each loop: its runs, tokens and what it got done.', { notes: ["The loops couldn't be loaded for this export."] });
  const costs = c.costs;
  const rows = costs.loops;
  const tot = costs.total;
  const { from, to } = c.opts;
  const facts: ExportFact[] = [
    { label: 'Loops that ran', value: rows.length },
    { label: 'Tokens, ballpark', value: int(tot.spend.tokens), note: `${pct(tot.spend.tokens, costs.all.tokens) ?? 0}% of every session's in the range` },
    { label: 'In runs (%)', value: pct(tot.byKind.runs.tokens, tot.spend.tokens) },
    { label: 'Between runs (%)', value: pct(tot.byKind.between.tokens, tot.spend.tokens) },
    { label: 'In sub-agents (%)', value: pct(tot.byKind.subagents.tokens, tot.spend.tokens) },
    { label: 'Runs', value: tot.runs },
    { label: 'Idle runs', value: tot.idleRuns, note: `${pct(tot.idleRuns, tot.runs) ?? 0}% of runs` },
    { label: 'Work hours', value: r2(tot.workHours) },
    { label: 'Tasks closed', value: tot.tasks },
    { label: 'Reports of finished work', value: tot.results },
    { label: 'Agent Manager Delux overhead, ballpark (%)', value: pct(tot.managerTokens, tot.spend.tokens) },
  ];
  const tables = [
    table('Each loop: what it did', rows, [
      ['loop', 'Loop', (l) => l.name],
      ['project', 'Project', (l) => l.project],
      ['model', 'Model now', (l) => l.model],
      ['effort', 'Effort', (l) => l.effort],
      ['cadence', 'Cadence', (l) => (l.loop.cadenceSeconds ? formatCadence(l.loop.cadenceSeconds) : null)],
      ['paused', 'Paused', (l) => l.loop.paused],
      ['runs', 'Runs', (l) => l.runs],
      ['idle_runs', 'Idle runs', (l) => l.idleRuns],
      ['idle_pct', 'Idle %', (l) => pct(l.idleRuns, l.runs)],
      ['work_hours', 'Work hours', (l) => r2(l.workHours)],
      ['minutes_per_work_run', 'Min per work run', (l) => ratio(l.workHours * 60, l.runs - l.idleRuns, r1)],
      ['tasks_closed', 'Tasks closed', (l) => l.tasks],
      ['finished_work', 'Finished work', (l) => l.results],
    ], c.limit),
    table('Each loop: what it used', rows, [
      ['loop', 'Loop', (l) => l.name],
      ['tokens_ballpark', 'Tokens (ballpark)', (l) => int(l.spend.tokens)],
      ['share_pct', 'Share of all %', (l) => pct(l.spend.tokens, costs.all.tokens)],
      ['in_runs', 'In runs', (l) => int(l.byKind.runs.tokens)],
      ['between_runs', 'Between runs', (l) => int(l.byKind.between.tokens)],
      ['subagents', 'Sub-agents', (l) => int(l.byKind.subagents.tokens)],
      ['idle_tokens_pct', 'On idle runs %', (l) => (l.idleShare === null ? null : r1(l.idleShare * 100))],
      ['per_work_run', 'Per work run', (l) => ratio(l.spend.tokens, l.runs - l.idleRuns)],
      ['per_task', 'Per task closed', (l) => ratio(l.spend.tokens, l.tasks)],
      ['input', 'Input', (l) => int(l.parts.input)],
      ['output', 'Output', (l) => int(l.parts.output)],
      ['cache_writes', 'Cache writes', (l) => int(l.parts.writes)],
      ['cache_reads', 'Cache reads', (l) => int(l.cacheReads)],
      ['manager_tokens', 'Delux overhead', (l) => int(l.managerTokens)],
    ], c.limit, 'Tokens (ballpark) are input, output and cache writes, with cache reads at a tenth. In runs, between runs and sub-agents add up to it.'),
  ];
  const texts: ExportSection['texts'] = [];
  const shown = rows.slice(0, Math.min(c.limit, MAX_ROWS));
  const inRange = (r: LoopRun) => {
    const at = runEnd(r) ?? Date.parse(r.startedAt);
    return at > from && at <= to;
  };
  if (c.opts.detail !== 'summary') {
    tables.push(
      table('What the numbers flag', shown.flatMap((l) => l.flags.map((f) => ({ loop: l.name, ...f }))), [
        ['loop', 'Loop', (f) => f.loop],
        ['about', 'About', (f) => FLAG_ABOUT[f.key] ?? f.key],
        ['flag', 'Flag', (f) => withoutMoney(f.text)],
        ['tokens', 'Tokens it concerns', (f) => int(f.tokens)],
      ], MAX_ROWS, "The Reporting tab's own flags on the range's numbers."),
    );
    const findings = shown.flatMap((l) => loopFindings(l.loop, c.loops as LoopView[], { now: to }).map((f) => ({ loop: l.name, ...f })));
    tables.push(
      table('Findings', findings, [
        ['loop', 'Loop', (f) => f.loop],
        ['severity', 'Severity', (f) => f.severity],
        ['finding', 'Finding', (f) => line(withoutMoney(f.title))],
        ['detail', 'Detail', (f) => line(withoutMoney(f.detail))],
        ['question', 'Question it raises', (f) => line(withoutMoney(f.question))],
      ], MAX_ROWS, "What the Loops tab's review finds in each loop's latest runs (up to 40, whatever the range), worst first."),
    );
    const status = shown.flatMap((l) => {
      const ended = l.loop.runs.filter((r) => r.endedAt && inRange(r));
      const seconds = ended.reduce((sum, r) => sum + (runMinutes(r) ?? 0) * 60, 0);
      return loopStatusTotals(ended).map(([name, s]) => ({ loop: l.name, status: name, hours: s / 3600, share: pct(s, seconds) }));
    });
    tables.push(
      table('Time by status', status, [
        ['loop', 'Loop', (s) => s.loop],
        ['status', 'Status', (s) => s.status],
        ['hours', 'Hours', (s) => r2(s.hours)],
        ['share_pct', 'Share of run time %', (s) => s.share],
      ], MAX_ROWS, "What each loop's runs in the range said they were doing (agentctl loop status), from the runs it keeps. Shares can pass 100% where a job ran beside the run."),
    );
  }
  if (c.opts.detail === 'full') {
    const runs = shown.flatMap((l) =>
      l.loop.runs.filter(inRange).map((r) => {
        const usage = wholeRunUsage(r);
        const statuses = Object.entries(r.statusSeconds ?? {})
          .sort((a, b) => b[1] - a[1])
          .map(([name, s]) => `${name} ${Math.round(s / 60)}m`)
          .join('; ');
        return { loop: l.name, run: r, usage, statuses };
      }),
    );
    tables.push(
      table('Runs', runs, [
        ['loop', 'Loop', (x) => x.loop],
        ['started', 'Started (UTC)', (x) => when(Date.parse(x.run.startedAt))],
        ['minutes', 'Minutes', (x) => {
          const m = runMinutes(x.run);
          return m === null ? null : r1(m);
        }],
        ['idle', 'Idle', (x) => x.run.idle],
        ['model', 'Model', (x) => x.run.engines?.[x.run.engines.length - 1]?.model ?? null],
        ['effort', 'Effort', (x) => x.run.engines?.[x.run.engines.length - 1]?.effort ?? null],
        ['tokens', 'Tokens', (x) => int(x.usage.reduce((sum, u) => sum + totalTokens(u), 0))],
        ['cache_reads', 'Cache reads', (x) => int(x.usage.reduce((sum, u) => sum + u.cacheRead, 0))],
        ['finished_work', 'Finished work', (x) => x.run.results],
        ['subagents', 'Sub-agents', (x) => x.run.subagents?.count ?? null],
        ['statuses', 'Time by status', (x) => x.statuses || null],
        ['note', 'What the run did', (x) => line(x.run.note)],
      ], MAX_ROWS, `Each loop keeps its latest ${LIMITS.loopRunsKept} runs: these are the ones in the range. Tokens leave cache reads out, and take in what the run's session and sub-agents used after it.`),
    );
    for (const l of shown) if (l.loop.instructions) texts.push({ title: `Instructions: ${l.name}`, body: maskSecrets(l.loop.instructions) });
  }
  return section('loops', 'Loops', 'Each loop: its runs, what it got done and what it used. Most tokens first.', { facts, tables, texts });
}

function tasksSection(c: Ctx): ExportSection {
  if (!c.tasks) return section('tasks', 'Tasks', 'The task boards: what got added and done.', { notes: ["The tasks couldn't be loaded for this export."] });
  const { from, to, project } = c.opts;
  const list = project === null ? c.tasks : c.tasks.filter((t) => t.project === project);
  const days = Math.max(1, Math.round((to - from) / DAY_MS));
  const m = taskMetrics(list, days, to, 'tasks');
  const pts = taskMetrics(list, days, to, 'points').totals;
  const tt = m.totals;
  const t = c.report.totals;
  const facts: ExportFact[] = [
    { label: 'Done in the range', value: tt.done },
    { label: 'Done in the range before, as long', value: tt.donePrev },
    { label: 'Effort points done in the range', value: pts.done, note: pts.guessed ? `${pts.guessed} tasks' points are guesses` : undefined },
    { label: 'Effort points done in the range before, as long', value: pts.donePrev },
    { label: 'Tasks with no effort points yet', value: pts.unestimated, note: 'they count 0 points' },
    { label: 'Added', value: tt.added },
    { label: 'Dropped', value: tt.dropped },
    { label: 'Started', value: tt.started },
    { label: 'Open now: New', value: tt.waiting },
    { label: 'Open now: In progress', value: tt.doing },
    { label: 'Open now: Blocked', value: tt.blocked },
    { label: 'Median lead time, added to done (hours)', value: tt.leadHours === null ? null : r1(tt.leadHours) },
    { label: 'Median cycle time, started to done (hours)', value: tt.cycleHours === null ? null : r1(tt.cycleHours), note: `of the ${tt.cycleCount} that had a start` },
    { label: 'Agent hours per task done', value: ratio(t.hours, tt.done, r2), note: 'all agent time, tasks or not' },
    { label: 'Tokens per task done', value: ratio(t.tokens, tt.done), note: 'all tokens, tasks or not' },
    { label: 'Tokens per effort point done', value: ratio(t.tokens, pts.done), note: 'all tokens, tasks or not' },
    { label: 'Imported already done, no date', value: tt.undated },
  ];
  const tables = [
    table('Added and done over time', m.periods, [
      ['period', 'Starts (local time)', (p) => p.key],
      ['added', 'Added', (p) => p.added],
      ['done', 'Done', (p) => p.done],
    ]),
    table('By kind of work', m.kinds, [
      ['kind', 'Kind of work', (k) => k.label],
      ['done_in_range', 'Done in range', (k) => k.doneInPeriod],
      ['done', 'Done, ever', (k) => k.done],
      ['in_progress', 'In progress', (k) => k.doing],
      ['blocked', 'Blocked', (k) => k.blocked],
      ['new', 'New', (k) => k.waiting],
      ['kind_guessed', 'Kind guessed from title', (k) => k.guessed],
    ]),
    ...(project === null
      ? [
          table('By project', m.projects, [
            ['project', 'Project', (p) => p.name],
            ['done_in_range', 'Done in range', (p) => p.doneInPeriod],
            ['done', 'Done, ever', (p) => p.done],
            ['in_progress', 'In progress', (p) => p.doing],
            ['blocked', 'Blocked', (p) => p.blocked],
            ['new', 'New', (p) => p.waiting],
          ]),
        ]
      : []),
    table('Time from added to done', m.spans, [
      ['span', 'Span', (s) => s.label],
      ['tasks', 'Tasks done in range', (s) => s.count],
    ]),
    table('Open tasks by age', m.ages, [
      ['age', 'Added', (a) => a.label],
      ['new', 'New', (a) => a.waiting],
      ['in_progress', 'In progress', (a) => a.doing],
      ['blocked', 'Blocked', (a) => a.blocked],
    ]),
  ];
  if (c.opts.detail !== 'summary') {
    tables.push(
      table('By group (sprint, epic or milestone)', m.groups, [
        ['group', 'Group', (g) => g.name],
        ['done_in_range', 'Done in range', (g) => g.doneInPeriod],
        ['done', 'Done, ever', (g) => g.done],
        ['open', 'Open', (g) => g.doing + g.blocked + g.waiting],
      ], c.limit),
      table("Topics: the titles' common words", m.topics, [
        ['topic', 'Word', (g) => g.name],
        ['done_in_range', 'Done in range', (g) => g.doneInPeriod],
        ['open', 'Open', (g) => g.doing + g.blocked + g.waiting],
      ], c.limit),
    );
  }
  if (c.opts.detail === 'full') {
    const touched = (iso: string | null) => {
      const at = iso ? Date.parse(iso) : NaN;
      return at > from && at <= to;
    };
    const rows = list
      .filter((x) => (x.status !== 'done' && x.status !== 'dropped') || touched(x.createdAt) || touched(x.doneAt) || touched(x.updatedAt))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    tables.push(
      table('Tasks open now, or changed in the range', rows, [
        ['key', 'Key', (x) => x.key],
        ['project', 'Project', (x) => x.project],
        ['title', 'Title', (x) => line(x.title)],
        ['status', 'Status', (x) => x.status],
        ['kind', 'Kind of work', (x) => WORK_TYPE_INFO[taskKind(x).type].label],
        ['group', 'Group', (x) => line(x.group)],
        ['added', 'Added (UTC)', (x) => when(Date.parse(x.createdAt))],
        ['started', 'Started (UTC)', (x) => (x.startedAt ? when(Date.parse(x.startedAt)) : null)],
        ['done', 'Done (UTC)', (x) => (x.doneAt ? when(Date.parse(x.doneAt)) : null)],
        ['lead_hours', 'Lead h', (x) => {
          const h = leadHoursOf(x);
          return h === null ? null : r1(h);
        }],
        ['loop', 'Loop', (x) => x.loop ?? null],
        ['note', 'Latest note', (x) => line(x.note)],
      ], MAX_ROWS),
    );
  }
  return section('tasks', 'Tasks', "The task boards: what got added and done in the range, how long it took, and what's open.", { facts, tables });
}

function manager(c: Ctx): ExportSection {
  const m = c.report.manager;
  const about = "The tokens the agents use only because they report to Agent Manager Delux. They're part of the sessions' tokens above, not on top of them.";
  if (!m.counted) return section('manager', 'Agent Manager Delux overhead', about, { notes: ['Nothing counted in the range: the PCs count it once they run an agentctl that does.'] });
  const t = c.report.totals;
  const all = t.tokens + t.cacheReads * CACHE_READ_FACTOR;
  const name = (s: string) => (s === 'instructions' ? 'CLAUDE.md section' : `agentctl ${s}`);
  const tables = [
    table('By feature', managerByFeature(m.bySource), [
      ['feature', 'Feature', (r) => r.label],
      ['commands', 'Commands', (r) => r.sources.map((x) => name(x.source)).join(', ')],
      ['calls', 'Calls', (r) => (r.feature === 'instructions' ? null : r.calls)],
      ['written', 'Written', (r) => int(r.written)],
      ['printed', 'Printed', (r) => int(r.added)],
      ['cache_reads', 'Cache reads', (r) => int(r.reread + r.extraTokens)],
      ['extra_requests', 'Extra requests', (r) => (r.feature === 'instructions' ? null : r.extraRequests)],
      ['tokens_ballpark', 'Tokens (ballpark)', (r) => int(r.tokens)],
      ['share_pct', 'Share of all %', (r) => pct(r.tokens, all)],
    ], Infinity, 'Each feature of Agent Manager Delux, its agentctl commands added up.'),
    table('By source', m.bySource, [
      ['source', 'Source', (r) => name(r.source)],
      ['calls', 'Calls', (r) => (r.source === 'instructions' ? null : r.calls)],
      ['written', 'Written', (r) => int(r.written)],
      ['printed', 'Printed', (r) => int(r.added)],
      ['cache_reads', 'Cache reads', (r) => int(r.reread + r.extraTokens)],
      ['extra_requests', 'Extra requests', (r) => (r.source === 'instructions' ? null : r.extraRequests)],
      ['tokens_ballpark', 'Tokens (ballpark)', (r) => int(r.tokens)],
      ['share_pct', 'Share of all %', (r) => pct(r.tokens, all)],
    ], Infinity, 'Written: the command lines the agents wrote. Printed: what agentctl printed back. Cache reads: that text read again by later requests, and what the extra requests read.'),
  ];
  if (c.opts.project === null) {
    tables.push(
      table('By project', m.byProject, [
        ['project', 'Project', (p) => p.project],
        ['tokens_ballpark', 'Tokens (ballpark)', (p) => int(p.tokens)],
        ['share_pct', "Share of the project's %", (p) => pct(p.tokens, p.sessionTokens)],
      ], c.limit),
    );
  }
  return section('manager', 'Agent Manager Delux overhead', about, {
    facts: [
      { label: 'Tokens, ballpark', value: int(m.tokens), note: 'new tokens, and cache reads at a tenth' },
      { label: 'Share of all tokens, ballpark (%)', value: pct(m.tokens, all) },
      { label: 'New tokens', value: int(m.newTokens), note: 'command lines written and what agentctl printed' },
      { label: 'Cache reads', value: int(m.cacheReads) },
      { label: 'agentctl calls', value: m.calls },
      { label: 'Extra requests', value: m.extraRequests, note: 'made only to carry on after an agentctl call that ran in a step of its own' },
    ],
    tables,
  });
}

function activity(c: Ctx): ExportSection {
  const { look } = c;
  const kindOf = (agentId: string, declared: TaskSummary['type'], texts: (string | null | undefined)[]) => {
    const r = look.root(agentId);
    return WORK_TYPE_INFO[workType({ declared: declared ?? r?.workType ?? null, kind: r?.kind ?? 'other', texts: [...texts, r?.story] }).type].label;
  };
  const session = (agentId: string) => look.root(agentId)?.name ?? agentId;
  const results = c.data.results.filter((r) => c.keep(r.agentId)).sort((a, b) => b.at.localeCompare(a.at));
  const tables = [
    table('Finished work', results, [
      ['at', 'When (UTC)', (r) => when(Date.parse(r.at))],
      ['project', 'Project', (r) => look.projectOf(r.agentId)],
      ['session', 'Session', (r) => line(session(r.agentId))],
      ['kind', 'Kind of work', (r) => kindOf(r.agentId, r.workType, [r.title, r.story])],
      ['title', 'What was finished', (r) => line(r.title)],
      ['story', 'Story', (r) => line(r.story)],
      ['commit', 'Commit', (r) => shaOf(r.commitUrl)],
    ], RESULT_ROWS[c.opts.detail], 'Newest first.'),
  ];
  const notes: string[] = [];
  if (c.opts.detail === 'full') {
    const nowMs = Date.parse(c.data.now);
    const turns = c.data.turns.filter((t) => c.keep(t.agentId)).sort((a, b) => b.startedAt.localeCompare(a.startedAt));
    const minutes = (t: (typeof turns)[number]) => {
      const end = t.endedAt ? Date.parse(t.endedAt) : Math.min(nowMs, Date.parse(look.agents.get(t.agentId)?.lastSeen ?? c.data.now));
      return r1(Math.min(Math.max(0, end - Date.parse(t.startedAt)), MAX_TURN_HOURS * 3_600_000) / 60_000);
    };
    tables.push(
      table('Requests', turns, [
        ['started', 'Started (UTC)', (t) => when(Date.parse(t.startedAt))],
        ['minutes', 'Minutes', minutes],
        ['outcome', 'Outcome', (t) => t.outcome],
        ['project', 'Project', (t) => look.projectOf(t.agentId)],
        ['session', 'Session', (t) => line(session(t.agentId))],
        ['kind', 'Kind of work', (t) => kindOf(t.agentId, t.workType, [t.story, t.prompt])],
        ['story', 'Story', (t) => line(t.story)],
        ...(c.opts.prompts ? ([['prompt', 'Prompt (start)', (t) => line(t.prompt?.slice(0, PROMPT_CHARS))]] as Col<(typeof turns)[number]>[]) : []),
      ], MAX_ROWS, `Newest first. Minutes are inside the range, ${MAX_TURN_HOURS} hours at most.${c.opts.prompts ? ` Prompts are cut to ${PROMPT_CHARS} characters.` : ''}`),
    );
  } else notes.push('Each request is listed in the Everything detail only.');
  return section('activity', 'Finished work and requests', 'The raw records behind the totals: each report of finished work, and with Everything, each request.', { tables, notes });
}

interface Term {
  term: string;
  meaning: string;
  /** The sections it's about; none for every export. */
  for?: ExportSectionId[];
}

const TERMS: Term[] = [
  { term: 'Session', meaning: 'One Claude Code agent: a conversation on a PC, working in one project. The sub-agents a session starts count for it.' },
  {
    term: 'Request',
    meaning: 'One prompt to a session and the work until it stops (a turn). It ends finished, failed or interrupted (a new prompt came first, or the session closed); one still running counts until its session went silent.',
  },
  {
    term: 'Agent time',
    meaning: `The requests' durations added up, each counted for ${MAX_TURN_HOURS} hours at most, and only the part inside the range. Sessions work side by side, so agent time can be more than the hours in the range. It's the time agents were busy, not time a person spent.`,
  },
  { term: 'Finish rate', meaning: 'Finished requests over the requests that ended.' },
  { term: 'Finished work', meaning: 'A report a session sends when it finishes a piece of work, usually with a commit: where it can, one task is one commit.' },
  { term: 'Tokens', meaning: "Input, output and cache writes added up, cache reads left out. They're counted when a request ends, so a long request lands all at once." },
  {
    term: 'Cache reads',
    meaning: 'The conversation each request reads again from the prompt cache. Every request reads all of it again, so cache reads far outnumber the other tokens: they are always listed apart, never inside Tokens.',
  },
  {
    term: 'Cache writes',
    meaning: 'Writing the conversation into the prompt cache. High when the context is written again and again, as when the cache expired between requests far apart.',
  },
  {
    term: 'Tokens (ballpark)',
    meaning: `Where a ballpark of what something costs is wanted (loops, the manager's overhead), cache reads count at ${CACHE_READ_FACTOR * 100}% of a token: tokens plus cache reads × ${CACHE_READ_FACTOR}. Still tokens, not money.`,
    for: ['loops', 'models', 'manager'],
  },
  {
    term: 'Kind of work',
    meaning:
      'What the work was. Technical: feature development, bug fixing, testing, refactoring, infrastructure, documentation. Non-technical: level design, game design, writing, art and audio, marketing and community, planning and research. And Other. ' +
      "A session names its kind (agentctl story --type); when it didn't, the words of its story or prompt decide, and failing that the kind of agent (guessed).",
  },
  { term: 'Story', meaning: "What a session said it's working on, often a task key and title. Requests from before a session named one stay under the session's name." },
  {
    term: 'Model',
    meaning: "The Claude model that answered (Opus, Sonnet, Haiku and their versions); a [1m] suffix is the 1M-token context. Tokens are known per model; a request's time isn't, as a session can switch models.",
  },
  {
    term: 'Loop',
    meaning:
      'A session that runs the same instructions on a schedule (its cadence), doing work such as taking tasks off the board, building, testing or playtesting. Each run starts with agentctl loop run and ends with a line on what it did.',
    for: ['loops', 'models', 'tasks'],
  },
  { term: 'Idle run', meaning: 'A run that found nothing to do. It still costs the tokens of checking.', for: ['loops', 'models'] },
  { term: 'Work run, work hours', meaning: 'A run that did something; work hours are those runs\' time, start to end.', for: ['loops', 'models'] },
  {
    term: 'In runs, between runs, sub-agents',
    meaning: "Where a loop's tokens went: its runs' requests; its session between runs (woken by a job that ended, a message, a compaction); and the sub-agents it started.",
    for: ['loops'],
  },
  {
    term: 'Status',
    meaning:
      "What a run says it's doing (agentctl loop status), such as Build, Tests, Orient (working out what to do), Locked (waiting for something another loop holds) or Waiting. Time by status shows where a run's time goes.",
    for: ['loops'],
  },
  { term: 'Effort', meaning: 'The reasoning effort a run ran at (low, medium, high and up).', for: ['loops', 'models'] },
  { term: 'Flags and findings', meaning: "What the manager's own numbers point at in a loop, each with the question it raises: leads, not verdicts.", for: ['loops'] },
  {
    term: 'Task',
    meaning: "An item on a project's task board: New, In progress, Blocked, Done or Dropped. A task counts for the loop that closed it (moved it to Done, or committed for it).",
    for: ['tasks', 'loops'],
  },
  { term: 'Lead time, cycle time', meaning: 'Lead time runs from added to done; cycle time from last started to done. Medians of what got done in the range.', for: ['tasks'] },
  {
    term: 'Agent Manager Delux overhead',
    meaning:
      "The tokens agents spend only because they report to the manager: its section of CLAUDE.md, which every request reads; the agentctl command lines agents write and what agentctl prints; and the extra requests made only to carry on after an agentctl call that ran in a step of its own. Estimated from the transcripts at about 4 characters a token.",
    for: ['manager', 'loops'],
  },
];

function caveats(opts: ExportOptions, sections: ReadonlySet<ExportSectionId>): string[] {
  const out = [
    'PCs on an older agentctl don\'t send some counts (tokens, the manager\'s overhead, sub-agents, statuses): each count starts when each PC updated, so the start of a long range can be thin.',
    "Tokens are counted when a request ends: a long request's tokens land all at once.",
    `A request counts for ${MAX_TURN_HOURS} hours at most: longer ones were left waiting.`,
    'Times are UTC (ISO 8601). Rows by day or week start at the exporter\'s local midnight.',
    'Text that looked like a key, token or password was masked.',
  ];
  if (sections.has('loops') || sections.has('models'))
    out.push(`Each loop keeps its latest ${LIMITS.loopRunsKept} runs: older runs count from day totals, without their model, tokens or statuses.`);
  if (sections.has('tasks')) out.push('Task states (New, In progress, Blocked) are as they are now, not as they were at the end of the range.');
  if (opts.project !== null) out.push(`Only the project ${opts.project} is in this export.`);
  return out;
}

function utcOffset(ms: number): string {
  const off = -new Date(ms).getTimezoneOffset();
  const abs = Math.abs(off);
  return `${off < 0 ? '-' : '+'}${String(Math.floor(abs / 60)).padStart(2, '0')}:${String(abs % 60).padStart(2, '0')}`;
}

export function buildExport(input: ExportInput, opts: ExportOptions): ExportDoc {
  const { from, to, project, detail } = opts;
  const minutes = (to - from) / 60_000;
  const days = (to - from) / DAY_MS;
  const data = sliceRange(input.data, from, to);
  const report = buildReport(data, { project, minutes });
  const picked = new Set(opts.sections);
  // Loop costs count runs and reports up to `now` themselves: they get the whole data, ending at the range's end.
  const costs = input.loops ? buildLoopCosts({ ...input.data, now: data.now, days }, input.loops, input.tasks, { project, minutes }) : null;
  const look = lookup(data.agents);
  const keep = (agentId: string) => project === null || look.projectOf(agentId) === project;
  const c: Ctx = {
    opts,
    limit: ROWS[detail],
    data,
    report,
    costs,
    loops: input.loops,
    tasks: input.tasks ? [...input.tasks] : null,
    look,
    keep,
    parts: tokenParts(data, keep),
  };
  const builders: Record<ExportSectionId, (c: Ctx) => ExportSection> = { work, projects, models, stories, loops, tasks: tasksSection, manager, activity };
  const sections = [overview(c), ...EXPORT_SECTIONS.filter((s) => picked.has(s.id)).map((s) => builders[s.id](c))];
  const objective = objectiveInfo(opts.objective);
  return {
    format: 'agent-manager-delux/review-export',
    version: 1,
    title: `Agent metrics for review: ${objective.label}`,
    scope: {
      generatedAt: new Date(opts.generatedAt).toISOString(),
      from: new Date(from).toISOString(),
      to: new Date(to).toISOString(),
      days: r2(days),
      utcOffset: utcOffset(to),
      project,
      objective: objective.label,
      detail: EXPORT_DETAILS.find((d) => d.id === detail)!.label,
      sections: sections.map((s) => s.title),
    },
    forTheReviewer: INTRO,
    background: opts.background.trim(),
    ask: opts.ask.trim(),
    replyFormat: REPLY_FORMAT,
    glossary: TERMS.filter((t) => !t.for || t.for.some((s) => picked.has(s))).map(({ term, meaning }) => ({ term, meaning })),
    caveats: caveats(opts, picked),
    sections,
  };
}

// ---- Files ----

/** A Markdown table cell: one line, its pipes escaped. */
function mdCell(v: Cell): string {
  if (v === null || v === undefined) return '–';
  if (typeof v === 'boolean') return v ? 'yes' : 'no';
  if (typeof v === 'number') return Number.isInteger(v) ? String(v) : String(r2(v));
  return v.replace(/\s+/g, ' ').replace(/\|/g, '\\|');
}

export function exportMarkdown(doc: ExportDoc): string {
  const s = doc.scope;
  const out: string[] = [
    `# ${doc.title}`,
    '',
    `Exported from Agent Manager Delux at ${s.generatedAt}. Range: ${s.from} to ${s.to} (${s.days} day${s.days === 1 ? '' : 's'}). ` +
      `Project: ${s.project ?? 'all projects'}. Detail: ${s.detail}. Local time is UTC${s.utcOffset}.`,
    '',
    '## For the reviewer',
    '',
    doc.forTheReviewer,
    '',
    '### Background',
    '',
    doc.background || '_None given._',
    '',
    '### What we want to know',
    '',
    doc.ask || '_Nothing in particular: tell us what stands out._',
    '',
    '### What to send back',
    '',
    doc.replyFormat,
    '',
    '## How to read the numbers',
    '',
    ...doc.glossary.map((g) => `- **${g.term}**: ${g.meaning}`),
    '',
    '### Caveats',
    '',
    ...doc.caveats.map((c) => `- ${c}`),
    '',
  ];
  for (const sec of doc.sections) {
    out.push(`## ${sec.title}`, '', sec.about, '');
    if (sec.facts.length) {
      for (const f of sec.facts) out.push(`- ${f.label}: **${mdCell(f.value)}**${f.note ? ` (${f.note})` : ''}`);
      out.push('');
    }
    for (const n of sec.notes) out.push(`> ${n}`, '');
    for (const t of sec.tables) {
      out.push(`### ${t.title}`, '');
      if (t.about) out.push(t.about, '');
      if (t.rows.length === 0) {
        out.push('_None in the range._', '');
        continue;
      }
      out.push(`| ${t.columns.map((col) => mdCell(col.label)).join(' | ')} |`, `|${t.columns.map(() => ' --- ').join('|')}|`);
      for (const row of t.rows) out.push(`| ${t.columns.map((col) => mdCell(row[col.key] ?? null)).join(' | ')} |`);
      out.push('');
      if (t.total > t.rows.length) out.push(`_The first ${t.rows.length} of ${t.total} rows: a higher detail has the rest._`, '');
    }
    for (const x of sec.texts) out.push(`### ${x.title}`, '', '~~~~markdown', x.body.trimEnd(), '~~~~', '');
  }
  return out.join('\n');
}

export const exportJsonText = (doc: ExportDoc): string => `${JSON.stringify(doc, null, 2)}\n`;

export function exportText(doc: ExportDoc, format: ExportFormat): string {
  return format === 'json' ? exportJsonText(doc) : exportMarkdown(doc);
}

/** "agent-metrics-loops-2026-12-08T10-15-00.md". */
export function exportFileName(objective: ExportObjective, format: ExportFormat, stamp: string): string {
  return `agent-metrics-${objective}-${stamp}.${format === 'json' ? 'json' : 'md'}`;
}
