// The New project page's facts and the message it writes: what a Claude Code session needs to set a
// project up, from the choices made there. The session does the work; the manager starts tracking the
// project by itself once a session runs in its folder.

import { LOOP_DRAFT_NAME, type KnownProject } from '@agent-manager-delux/shared';

/** What can be taken over from an existing project. */
export const COPY_PARTS = [
  {
    id: 'setup',
    label: 'How it is set up',
    hint: 'Its CLAUDE.md, skills, settings, folder layout, and build and test scripts, rewritten for the new project. The safe pick when only the way of working carries over.',
    ask: 'How it is set up: its CLAUDE.md, .claude/skills and settings, folder layout, tooling, and build and test scripts. Rewrite names, paths and commands for the new project, and leave out what does not apply.',
  },
  {
    id: 'gameplay',
    label: 'How it plays or works',
    hint: 'Its mechanics and systems: the code behind them, without its content.',
    ask: 'How it plays or works: its mechanics and core systems, and the code behind them. Bring them over working and tested, without its content (levels, characters, story).',
  },
  {
    id: 'style',
    label: 'Its style',
    hint: 'The look, sound and tone: colors, fonts, art direction, writing voice.',
    ask: 'Its style: the look, sound and tone (colors, fonts, art direction, shared assets, writing voice). Write it down in a short style guide in the new project.',
  },
  {
    id: 'story',
    label: 'Its world, as a continuation',
    hint: 'A sequel or side story: characters, places and what has happened so far.',
    ask: 'Its world: the new project continues it. Read its story, characters and places, and write what the new one builds on in a short notes file.',
  },
] as const;
export type CopyPart = (typeof COPY_PARTS)[number]['id'];

export interface NewProjectPlan {
  name: string;
  goal: string;
  machine: string;
  /** The folder it goes in, or '' for beside the PC's other projects. */
  folder: string;
  copy: { project: string; parts: readonly CopyPart[]; notes: string } | null;
  /** The sentence that starts its first loop (newLoopPrompt), when one was made. */
  loop: { name: string; prompt: string } | null;
}

/** Agent Manager Delux itself: anyone who set it up from its repo has it as a project, but it's not one of theirs to copy. */
export function isManagerProject(project: string): boolean {
  return /^agent[\s-]*manager([\s-]*deluxe?)?$/i.test(project.trim());
}

/** The projects to copy from: every one known but the manager's own. */
export const ownProjects = (known: readonly KnownProject[]): KnownProject[] => known.filter((k) => !isManagerProject(k.project));

/** The PCs that report here, the most recently used first. */
export function knownPcs(known: readonly KnownProject[]): string[] {
  return [...new Set([...known].sort((a, b) => b.lastSeen.localeCompare(a.lastSeen)).flatMap((k) => k.machines))];
}

/** What's wrong with a project's name, or null: it becomes a folder and goes into commands. */
export function nameProblem(name: string, known: readonly KnownProject[]): string | null {
  const n = name.trim();
  if (!n) return null;
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,59}$/.test(n) || n.endsWith('.')) return 'Letters, numbers, - _ and . only, with no spaces: it becomes the folder’s name';
  if (known.some((k) => k.project.toLowerCase() === n.toLowerCase())) return 'There is a project with this name already';
  return null;
}

export const loopNameOk = (name: string) => LOOP_DRAFT_NAME.test(name.trim());

/** The message that has a Claude Code session on the PC set the project up. */
export function newProjectPrompt(p: NewProjectPlan): string {
  const steps: string[] = [];
  steps.push(
    p.folder.trim()
      ? `Make the folder ${p.folder.trim()} and start a git repository in it. If the folder exists and has files in it, stop and ask me first.`
      : `Make a folder named ${p.name} where my projects are on this PC (the folder this session is in, or the one above it if this session is in a project), and start a git repository in it. If a folder with that name exists and has files in it, stop and ask me first.`,
  );
  if (p.copy) {
    const parts = COPY_PARTS.filter((c) => p.copy!.parts.includes(c.id));
    steps.push(
      `Take these over from my project ${p.copy.project}. Find its folder on this PC; if it isn't here, ask me where to get it. Read it, change nothing in it, and never copy its secrets, keys, .env files, git history or build output:\n` +
        parts.map((c) => `   - ${c.ask}`).join('\n') +
        (p.copy.notes.trim() ? `\n   - Also: ${p.copy.notes.trim()}` : ''),
    );
  }
  steps.push(
    'Write a README that says what the project is, and a CLAUDE.md with how to build, run and test it. Set up the smallest version that runs, and check that it does.',
  );
  steps.push('Make the first commit. Do not publish it or make an online repository unless I ask.');
  steps.push(
    `Put the first pieces of work on its board: for each, agentctl tasks add "<title>" --effort <points> --game "${p.name}". Five to ten, small enough to finish in one go, the first ones first.`,
  );
  steps.push(
    p.loop
      ? `Tell me it's ready and where its folder is. I then open Claude Code in that folder and send it this, which starts its first loop, "${p.loop.name}":\n   ${p.loop.prompt}`
      : `Tell me it's ready and where its folder is, so I can open Claude Code there.`,
  );
  return [
    `Set up a new project on this PC (${p.machine}): ${p.name}.`,
    '',
    `What it is: ${p.goal.trim()}`,
    '',
    `Agent Manager Delux is set up on this PC already: don't install it again. It picks the project up by itself, named after its folder, once a Claude Code session runs there. agentctl is node "$HOME/.agent-manager/agentctl.js".`,
    '',
    ...steps.map((s, i) => `${i + 1}. ${s}`),
  ].join('\n');
}
