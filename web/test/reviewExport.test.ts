import type { LoopRun, LoopView, ReportingAgent, ReportingResponse, TaskSummary } from '@agent-manager-delux/shared';
import { describe, expect, it } from 'vitest';
import {
  buildExport,
  EXPORT_OBJECTIVES,
  exportFileName,
  exportJsonText,
  exportMarkdown,
  objectiveInfo,
  sliceRange,
  type ExportOptions,
} from '../src/lib/reviewExport';

const agent = (id: string, extra: Partial<ReportingAgent> = {}): ReportingAgent => ({
  id,
  name: id,
  kind: 'claude-code',
  machine: 'pc',
  project: 'game',
  parentId: null,
  story: null,
  workType: null,
  model: null,
  lastSeen: '2026-12-08T12:00:00.000Z',
  ...extra,
});
const tokens = (output: number, cacheRead = 0, model = 'claude-opus-5-5') => [{ model, input: 100, output, cacheWrite: 0, cacheWrite1h: 0, cacheRead }];

const data: ReportingResponse = {
  now: '2026-12-08T12:00:00.000Z',
  days: 30,
  agents: [agent('s1', { story: 'T-1: Level 3', workType: 'level-design' }), agent('s2', { project: 'site', name: 'site | session' })],
  turns: [
    // Starts before the range and ends inside it: only the part inside counts.
    { agentId: 's1', startedAt: '2026-12-06T23:00:00.000Z', endedAt: '2026-12-07T01:00:00.000Z', outcome: 'finished', prompt: 'Block it out', story: 'T-1: Level 3', workType: 'level-design' },
    { agentId: 's2', startedAt: '2026-12-07T10:00:00.000Z', endedAt: '2026-12-07T10:30:00.000Z', outcome: 'finished', prompt: 'password=hunter22secret and the form', story: null, workType: 'testing' },
    // After the range.
    { agentId: 's2', startedAt: '2026-12-08T11:00:00.000Z', endedAt: '2026-12-08T11:30:00.000Z', outcome: 'finished', prompt: 'later', story: null, workType: 'testing' },
  ],
  usage: [
    { agentId: 's1', at: '2026-12-07T01:00:00.000Z', usage: tokens(1000, 50_000), story: 'T-1: Level 3', workType: 'level-design' },
    { agentId: 's2', at: '2026-12-07T10:30:00.000Z', usage: tokens(400, 0, 'claude-sonnet-5-5'), story: null, workType: 'testing' },
    { agentId: 's2', at: '2026-12-08T11:30:00.000Z', usage: tokens(9999), story: null, workType: 'testing' },
  ],
  results: [{ agentId: 's1', at: '2026-12-07T01:00:00.000Z', title: 'Level 3 | blockout', commitUrl: 'https://github.com/o/r/commit/abcdef1234567', story: 'T-1: Level 3', workType: 'level-design' }],
};

const from = Date.parse('2026-12-07T00:00:00.000Z');
const to = Date.parse('2026-12-08T00:00:00.000Z');

const options = (change: Partial<ExportOptions> = {}): ExportOptions => {
  const o = objectiveInfo('health');
  return { objective: o.id, detail: o.detail, sections: o.sections, from, to, project: null, background: 'Our setup.', ask: o.ask, prompts: false, generatedAt: to, ...change };
};

describe('sliceRange', () => {
  it('clips requests to the range and keeps only reports inside it', () => {
    const s = sliceRange(data, from, to);
    expect(s.now).toBe('2026-12-08T00:00:00.000Z');
    expect(s.days).toBe(1);
    expect(s.turns.map((t) => t.startedAt)).toEqual(['2026-12-07T00:00:00.000Z', '2026-12-07T10:00:00.000Z']);
    expect(s.usage).toHaveLength(2);
    expect(s.results).toHaveLength(1);
  });
});

describe('buildExport', () => {
  it('counts only the range: an hour and a half of agent time, the tokens before the range end', () => {
    const doc = buildExport({ data, loops: [], tasks: [] }, options());
    const overview = doc.sections[0]!;
    expect(overview.id).toBe('overview');
    const fact = (label: string) => overview.facts.find((f) => f.label === label)?.value;
    expect(fact('Agent time (hours)')).toBe(1.5);
    expect(fact('Requests')).toBe(2);
    expect(fact('Tokens (cache reads left out)')).toBe(1600);
    expect(fact('Cache reads')).toBe(50_000);
  });

  it("follows the objective's sections, the overview first", () => {
    const o = objectiveInfo('loops');
    const doc = buildExport({ data, loops: [], tasks: [] }, options({ objective: o.id, sections: o.sections, detail: o.detail }));
    expect(doc.sections.map((s) => s.id)).toEqual(['overview', 'models', 'loops', 'tasks', 'manager']);
    expect(doc.title).toBe('Agent metrics for review: Loop optimization');
  });

  it('says when the loops or tasks could not be loaded', () => {
    const doc = buildExport({ data, loops: null, tasks: null }, options({ sections: ['loops', 'tasks'] }));
    expect(doc.sections.find((s) => s.id === 'loops')!.notes[0]).toMatch(/couldn't be loaded/);
    expect(doc.sections.find((s) => s.id === 'tasks')!.notes[0]).toMatch(/couldn't be loaded/);
  });

  it('explains only the terms of the sections in it', () => {
    const terms = (sections: ExportOptions['sections']) => buildExport({ data, loops: [], tasks: [] }, options({ sections })).glossary.map((g) => g.term);
    expect(terms(['work'])).not.toContain('Idle run');
    expect(terms(['loops'])).toContain('Idle run');
  });

  it('lists each request only at Everything, and its prompt only when asked, secrets masked', () => {
    const requests = (change: Partial<ExportOptions>) =>
      buildExport({ data, loops: [], tasks: [] }, options({ sections: ['activity'], ...change }))
        .sections.find((s) => s.id === 'activity')!
        .tables.find((t) => t.title === 'Requests');
    expect(requests({ detail: 'detailed' })).toBeUndefined();
    expect(requests({ detail: 'full' })!.columns.map((c) => c.key)).not.toContain('prompt');
    const withPrompts = requests({ detail: 'full', prompts: true })!;
    const prompt = withPrompts.rows.map((r) => r.prompt).find((p) => String(p).includes('form'));
    expect(prompt).toContain('[masked]');
    expect(prompt).not.toContain('hunter22secret');
  });

  it('gives the finished work with its short commit', () => {
    const doc = buildExport({ data, loops: [], tasks: [] }, options({ sections: ['activity'] }));
    const rows = doc.sections.find((s) => s.id === 'activity')!.tables[0]!.rows;
    expect(rows).toEqual([expect.objectContaining({ title: 'Level 3 | blockout', commit: 'abcdef1', project: 'game' })]);
  });

  it('keeps to one project when asked', () => {
    const doc = buildExport({ data, loops: [], tasks: [] }, options({ project: 'site', sections: ['projects'] }));
    const rows = doc.sections.find((s) => s.id === 'projects')!.tables[0]!.rows;
    expect(rows.map((r) => r.project)).toEqual(['site']);
    expect(doc.caveats.some((c) => c.includes('site'))).toBe(true);
  });

  it('has a question and a set of sections for every objective', () => {
    for (const o of EXPORT_OBJECTIVES) {
      expect(o.ask.length).toBeGreaterThan(50);
      expect(o.sections.length).toBeGreaterThan(0);
    }
  });
});

describe('the files', () => {
  it('writes Markdown with the brief, the terms and tables whose pipes are escaped, and no money', () => {
    const md = exportMarkdown(buildExport({ data, loops: [], tasks: [] }, options({ sections: ['work', 'activity'] })));
    expect(md).toMatch(/^# Agent metrics for review: Overall health check/);
    expect(md).toContain('## For the reviewer');
    expect(md).toContain('Our setup.');
    expect(md).toContain('## How to read the numbers');
    expect(md).toContain('| Kind of work | Group |');
    expect(md).toContain('Level 3 \\| blockout');
    expect(md).not.toMatch(/\$\d/);
  });

  it('writes JSON that reads back', () => {
    const doc = buildExport({ data, loops: [], tasks: [] }, options());
    expect(JSON.parse(exportJsonText(doc))).toEqual(doc);
  });

  it('names the file by objective and format', () => {
    expect(exportFileName('models', 'markdown', '2026-12-08T10-00-00')).toBe('agent-metrics-models-2026-12-08T10-00-00.md');
    expect(exportFileName('models', 'json', 'x')).toBe('agent-metrics-models-x.json');
  });
});

describe('loops and tasks', () => {
  const OPUS = 'claude-opus-5-5';
  const at = (hours: number) => new Date(to - hours * 3_600_000).toISOString();
  const run = (hoursAgo: number, minutes: number, idle: boolean, note: string): LoopRun => ({
    id: `r${hoursAgo}`,
    agentId: 's1',
    startedAt: at(hoursAgo),
    endedAt: at(hoursAgo - minutes / 60),
    note,
    idle,
    usage: tokens(2000, 100_000),
    engines: [{ model: OPUS, effort: 'medium' }],
    results: idle ? 0 : 1,
    statusSeconds: idle ? { Orient: minutes * 60 } : { Build: minutes * 40, Tests: minutes * 20 },
  });
  const loop = {
    id: 'L1',
    name: 'Task loop',
    title: null,
    project: 'game',
    agentId: 's1',
    agentName: 's1',
    kind: 'claude-code',
    machine: 'pc',
    instructions: '# Each run\nTake the next task. api_key=abcdefghijklmnop',
    cadenceSeconds: 1800,
    paused: false,
    runs: [run(3, 20, false, 'T-2: done'), run(6, 2, true, 'nothing to do'), run(9, 30, false, 'T-1: done')],
    runCount: 3,
    idleCount: 1,
    lastRunAt: at(3),
    usageTotals: [],
    results: [],
    resultCount: 2,
    days: {},
    agentState: null,
  } as unknown as LoopView;
  const task = (key: string, status: TaskSummary['status'], doneHoursAgo: number | null): TaskSummary =>
    ({
      id: `game/${key}`,
      project: 'game',
      key,
      title: `${key} | a level`,
      bodyChars: 0,
      status,
      type: 'level-design',
      group: null,
      source: null,
      note: null,
      agentId: 's1',
      agentName: 's1',
      createdAt: at(20),
      updatedAt: at(doneHoursAgo ?? 10),
      startedAt: at(12),
      doneAt: doneHoursAgo === null ? null : at(doneHoursAgo),
      keyName: null,
      loop: 'Task loop',
    }) as TaskSummary;
  const loopData: ReportingResponse = {
    ...data,
    usage: [...data.usage, ...loop.runs.map((r) => ({ agentId: 's1', at: r.endedAt!, usage: r.usage, story: null, workType: null, loop: 'L1' }))],
  };
  const tasks = [task('T-1', 'done', 8.5), task('T-2', 'done', 2.7), task('T-3', 'doing', null)];

  it('gives each loop, its findings, time by status, runs and instructions at Everything', () => {
    const o = objectiveInfo('loops');
    const doc = buildExport({ data: loopData, loops: [loop], tasks }, options({ objective: o.id, sections: o.sections, detail: 'full' }));
    const loops = doc.sections.find((s) => s.id === 'loops')!;
    const t = (title: string) => loops.tables.find((x) => x.title === title)!;
    expect(t('Each loop: what it did').rows[0]).toMatchObject({ loop: 'Task loop', runs: 3, idle_runs: 1, tasks_closed: 2, cadence: '30 min' });
    expect(t('Time by status').rows.map((r) => r.status)).toEqual(['Build', 'Tests', 'Orient']);
    expect(t('Runs').rows).toHaveLength(3);
    expect(loops.texts[0]!.body).toContain('api_key=[masked]');
    const tasksSection = doc.sections.find((s) => s.id === 'tasks')!;
    expect(tasksSection.facts.find((f) => f.label === 'Done in the range')!.value).toBe(2);
    expect(tasksSection.tables.find((x) => x.title === 'Tasks open now, or changed in the range')!.rows).toHaveLength(3);
    const md = exportMarkdown(doc);
    expect(md).toContain('~~~~markdown\n# Each run');
  });

  it('cuts the rows to the detail', () => {
    const many = Array.from({ length: 30 }, (_, i) => task(`T-${i + 10}`, 'doing', null));
    const doc = buildExport({ data: loopData, loops: [loop], tasks: many }, options({ sections: ['tasks', 'stories'], detail: 'summary' }));
    expect(doc.sections.find((s) => s.id === 'tasks')!.tables.some((x) => x.title.startsWith('Tasks open now'))).toBe(false);
  });
});
