import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { groupName, loopFromDoc, priorityFromDoc, scanTaskFolder, statusFromDoc, wordsOf } from '../src/tasks';

let root: string;

function file(path: string, text: string) {
  const full = join(root, path);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, text);
}

const byTitle = (r: ReturnType<typeof scanTaskFolder>) => Object.fromEntries(r.tasks.map((t) => [t.title, t]));

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'am-tasks-'));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('statusFromDoc', () => {
  it('reads the status lines task files use', () => {
    expect(statusFromDoc('# Story\n\n**Status**: ✅ Complete\n')).toBe('done');
    expect(statusFromDoc('- **Status**: Retired 2026-11-04, not to be built')).toBe('dropped');
    expect(statusFromDoc('**Status**: 🔒 Blocked — backend endpoint not implemented')).toBe('blocked');
    expect(statusFromDoc('Status: 🟡 In Progress')).toBe('doing');
    expect(statusFromDoc('  "status": "ready_to_generate",')).toBeNull();
    expect(statusFromDoc('## Status Note (Aug 6)\nStill waiting.')).toBeNull();
  });
});

describe('names', () => {
  it('turns folder and file names into words', () => {
    expect(groupName('SPRINT_24_WRITING_SCENE_WIZARD')).toBe('Sprint 24: Writing scene wizard');
    expect(groupName('sprint-06')).toBe('Sprint 6');
    expect(wordsOf('RECORD_ITEM_VIEW_WIRING')).toBe('Record item view wiring');
    expect(wordsOf('agent-access')).toBe('Agent access');
  });
});

describe('scanTaskFolder', () => {
  it('reads sprint folders with ToDo and Done, leaving numbers every sprint shares out of the keys', () => {
    file('scrum/VISUAL_OVERVIEW.md', '# Overview');
    file('scrum/SPRINT_24_WRITING_SCENE_WIZARD/README.md', '# Sprint 24');
    file('scrum/SPRINT_24_WRITING_SCENE_WIZARD/Done/STORY_01_SCENES_LIST.md', '# Story 01: Scenes list entry panel\n\nDone and dusted.');
    file('scrum/SPRINT_24_WRITING_SCENE_WIZARD/ToDo/STORY_08_RECORD_ITEM_VIEW_WIRING.md', '# Story 08: RecordItemView Wiring\n\n**Status**: 🔒 Blocked — no endpoint\n');
    file('scrum/SPRINT_23_PRE_LAUNCH/InProgress/STORY_01_CHECKLIST.md', 'No heading here.');
    const r = scanTaskFolder(join(root, 'scrum'), root);
    const t = byTitle(r);
    expect(Object.keys(t).sort()).toEqual(['Checklist', 'RecordItemView Wiring', 'Scenes list entry panel']);
    expect(t['Scenes list entry panel']).toMatchObject({
      status: 'done',
      group: 'Sprint 24: Writing scene wizard',
      type: 'feature',
      body: 'Done and dusted.',
      source: 'scrum/SPRINT_24_WRITING_SCENE_WIZARD/STORY_01_SCENES_LIST.md',
    });
    // Story 01 is in two sprints: no key, so the manager numbers them.
    expect(t['Scenes list entry panel']!.key).toBeUndefined();
    expect(t['Checklist']!.key).toBeUndefined();
    // Story numbers repeat from sprint to sprint, so none of them is a key, 08 included.
    expect(t['RecordItemView Wiring']).toMatchObject({ status: 'blocked', group: 'Sprint 24: Writing scene wizard' });
    expect(t['RecordItemView Wiring']!.key).toBeUndefined();
    expect(r.notes[0]).toContain('repeat');
    // Numbered in order: Sprint 23 before Sprint 24.
    expect(r.tasks.map((x) => x.title)).toEqual(['Checklist', 'Scenes list entry panel', 'RecordItemView Wiring']);
  });

  it('reads story folders: backlog ones are New unless their status line says otherwise, sprint ones by their status', () => {
    file('docs/scrum/backlog/story-ac-01-agent-access/story.md', '# Story AC-01: An agent gets its own access\n\n- **Status**: Retired 2026-11-04, not to be built\n');
    file('docs/scrum/backlog/story-ac-02-agents-propose/story.md', '# Story AC-02: Agents propose, the owner decides\n');
    file('docs/scrum/sprint-06/story-001-vision-analysis/story.md', '# Vision analysis prompts\n\n- **Status**: ✅ Complete\n');
    file('docs/scrum/sprint-06/bug-002-cache-not-used/notes.md', '# Promptconfig cache not used\n');
    file('docs/scrum/process/story-template.md', '# Story template');
    file('docs/scrum/backlog/AUDIT-2026-10-09.md', '# Backend audit');
    const t = byTitle(scanTaskFolder(join(root, 'docs/scrum'), root, ['process']));
    expect(t['Backend audit']!.key).toBeUndefined();
    delete t['Backend audit'];
    expect(Object.keys(t).sort()).toEqual(['Agents propose, the owner decides', 'An agent gets its own access', 'Promptconfig cache not used', 'Vision analysis prompts']);
    expect(t['An agent gets its own access']).toMatchObject({ key: 'AC-01', status: 'dropped', group: null, source: 'docs/scrum/story-ac-01-agent-access' });
    expect(t['Agents propose, the owner decides']).toMatchObject({ key: 'AC-02', status: 'new' });
    expect(t['Vision analysis prompts']).toMatchObject({ key: 'T-1', status: 'done', group: 'Sprint 6', type: 'feature' });
    expect(t['Promptconfig cache not used']).toMatchObject({ key: 'T-2', status: 'new', type: 'bugfix' });
  });

  it('reads a todo, in-progress, blocked, done board of numbered tasks, the same after a file moves', () => {
    file('Tasks/README.md', '# The board');
    file('Tasks/todo/1763-boss-phase-two.md', '# Task 1763: Boss phase two\n\nThe boss gets angrier.');
    file('Tasks/in-progress/1750-clunk-sounds.md', '# Clunk sounds\n');
    file('Tasks/blocked/1701-steam-page.md', '# Steam page\n\nWaiting on art.');
    file('Tasks/done/O-008-analyze-vision.md', '# O-008: AnalyzeVision in one call\n');
    const first = scanTaskFolder(join(root, 'Tasks'), root);
    expect(first.tasks.map((t) => [t.key, t.status, t.title])).toEqual([
      ['T-1701', 'blocked', 'Steam page'],
      ['T-1750', 'doing', 'Clunk sounds'],
      ['T-1763', 'new', 'Boss phase two'],
      ['O-008', 'done', 'AnalyzeVision in one call'],
    ]);
    expect(first.tasks.find((t) => t.key === 'T-1763')!.source).toBe('Tasks/1763-boss-phase-two.md');

    renameSync(join(root, 'Tasks/todo/1763-boss-phase-two.md'), join(root, 'Tasks/done/1763-boss-phase-two.md'));
    const again = scanTaskFolder(join(root, 'Tasks'), root).tasks.find((t) => t.key === 'T-1763')!;
    expect(again).toMatchObject({ status: 'done', source: 'Tasks/1763-boss-phase-two.md' });
  });

  it('takes one status folder alone, and leaves dated notes without a key', () => {
    file('Tasks/todo/2026-11-04-ideas.md', '# 2026 roadmap\n');
    const [t] = scanTaskFolder(join(root, 'Tasks/todo'), root).tasks;
    expect(t).toMatchObject({ status: 'new', title: '2026 roadmap' });
    expect(t!.key).toBeUndefined();
  });
});

describe('dates from git', () => {
  function commit(when: string, message: string) {
    const env = { ...process.env, GIT_AUTHOR_DATE: when, GIT_COMMITTER_DATE: when };
    execFileSync('git', ['-C', root, 'add', '-A'], { stdio: 'ignore', env });
    execFileSync('git', ['-C', root, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-q', '-m', message], { stdio: 'ignore', env });
  }

  it('dates a task from when its file was first committed, and finished from when it got to done or its status line said so', () => {
    execFileSync('git', ['-C', root, 'init', '-q'], { stdio: 'ignore' });
    file('Tasks/todo/12-boss-attacks.md', '# Boss attacks\n');
    file('Tasks/stories/story-31.md', '# Dens\n\nStatus: To do\n');
    commit('2026-10-01T09:00:00Z', 'Add tasks');
    mkdirSync(join(root, 'Tasks/done'), { recursive: true });
    renameSync(join(root, 'Tasks/todo/12-boss-attacks.md'), join(root, 'Tasks/done/12-boss-attacks.md'));
    commit('2026-10-05T09:00:00Z', 'Boss attacks done');
    file('Tasks/stories/story-31.md', '# Dens\n\nStatus: Done\n');
    file('Tasks/done/12-boss-attacks.md', '# Boss attacks\n\nNotes after it was done.\n');
    commit('2026-10-07T09:00:00Z', 'Dens done; notes');
    // Not committed yet: it goes by the file's own times.
    file('Tasks/todo/40-title-screen.md', '# Title screen\n');

    const before = Date.now() - 60_000;
    const scan = scanTaskFolder(join(root, 'Tasks'), root, [], { dates: true });
    const tasks = byTitle(scan);
    expect(tasks['Boss attacks']).toMatchObject({ key: 'T-12', status: 'done', createdAt: '2026-10-01T09:00:00.000Z', doneAt: '2026-10-05T09:00:00.000Z' });
    expect(tasks['Dens']).toMatchObject({ status: 'done', createdAt: '2026-10-01T09:00:00.000Z', doneAt: '2026-10-07T09:00:00.000Z' });
    expect(tasks['Title screen']!.doneAt).toBeUndefined();
    expect(Date.parse(tasks['Title screen']!.createdAt!)).toBeGreaterThan(before);
    // Without dates asked for, none are sent.
    expect(scanTaskFolder(join(root, 'Tasks'), root).tasks.some((t) => t.createdAt || t.doneAt)).toBe(false);
  });

  it('names the commit that finished a task: the one that moved it to done, or that last changed a file done by its status line', () => {
    execFileSync('git', ['-C', root, 'init', '-q'], { stdio: 'ignore' });
    file('Tasks/todo/12-boss-attacks.md', '# Boss attacks\n');
    file('Tasks/stories/story-31.md', '# Dens\n\nStatus: To do\n');
    commit('2026-10-01T09:00:00Z', 'Add tasks');
    mkdirSync(join(root, 'Tasks/done'), { recursive: true });
    renameSync(join(root, 'Tasks/todo/12-boss-attacks.md'), join(root, 'Tasks/done/12-boss-attacks.md'));
    commit('2026-10-05T09:00:00Z', 'T-12: boss attacks');
    const moved = execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    file('Tasks/stories/story-31.md', '# Dens\n\nStatus: Done\n');
    file('Tasks/done/12-boss-attacks.md', '# Boss attacks\n\nNotes after it was done.\n');
    commit('2026-10-07T09:00:00Z', 'Dens done; notes');
    const last = execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    const tasks = byTitle(scanTaskFolder(join(root, 'Tasks'), root, [], { dates: true }));
    expect(tasks['Boss attacks']!.commit).toBe(moved);
    expect(tasks['Dens']!.commit).toBe(last);
  });
});

describe('loops and numbers', () => {
  it('reads the loop a task names, or the one its latest dated note names', () => {
    expect(loopFromDoc('# 1801: Pile driver\n\nLoop: boss\n\nThe body.')).toBe('boss');
    expect(loopFromDoc('# Weapon\n**Loop**: `weapon`\n')).toBe('weapon');
    const notes = '## Notes\n- 2026-12-03 10:00 (Boss Loop [57ab1e]): looked at it\n- 2026-12-04 09:10 (task loop): closed\n';
    expect(loopFromDoc(notes)).toBe('task loop');
    expect(loopFromDoc('The game loop (main loop) runs at 60 Hz.')).toBeNull();
  });

  it('reads the priority a task file names', () => {
    expect(priorityFromDoc('# Ice\n\nPriority: high\n')).toBe('high');
    expect(priorityFromDoc('# Ice\n**Priority:** P0 (the demo needs it)\n')).toBe('extra-high');
    expect(priorityFromDoc('- Priority: Extra high\n')).toBe('extra-high');
    expect(priorityFromDoc('No priority here: high hopes.')).toBeNull();
  });

  it('keeps numbers as keys when only a few repeat by accident, and drops a title number that is the key', () => {
    file('Tasks/todo/1824-spiral-tower.md', '# 1824: Or revamp the spiral tower\n\nLoop: level\n');
    file('Tasks/done/185-den-test.md', '# 185: Den test\n');
    file('Tasks/done/185-build-picked-ui.md', '# Build picked UI\n');
    for (let n = 200; n < 210; n++) file(`Tasks/done/${n}-task.md`, `# Task number ${n}\n`);
    const r = scanTaskFolder(join(root, 'Tasks'), root);
    const t = byTitle(r);
    expect(t['Or revamp the spiral tower']).toMatchObject({ key: 'T-1824', loop: 'level' });
    expect(t['Task number 203']!.key).toBe('T-203');
    // The two 185s lose their keys; the manager numbers them.
    expect(t['185: Den test']).toBeUndefined();
    expect(t['Den test']!.key).toBeUndefined();
    expect(t['Build picked UI']!.key).toBeUndefined();
    expect(r.notes.join(' ')).toContain('T-185');
  });
});
