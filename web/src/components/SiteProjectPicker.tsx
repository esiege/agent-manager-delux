// The one project picker, in the header beside your name: what's picked filters every tab that can be
// filtered by project, and is still picked on the next visit (lib/siteProject).

import { Badge, Combobox, Text, Tooltip, useCombobox } from '@mantine/core';
import { IconCheck, IconChevronDown, IconStack2 } from '@tabler/icons-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { PROJECT_LIST, projectChoices, useKnownProjects } from '../hooks/useKnownProjects';
import { countIn, mergeProjects, NO_PROJECT, projectOnPage, PROJECT_ROUTES, searchForProject, setSiteProject, spelledAs, splitRecent, useOpenPageProjects, useRecentProjects, useSiteProject } from '../lib/siteProject';

/** The option for every project: no project can have this name. */
const ALL = ' all';
const labelOf = (project: string | null) => (project === null ? 'All projects' : project === NO_PROJECT ? 'No project' : project);

/** What waits on you in each project: questions on the Feedback tab, and chats not read. */
export interface ProjectWaiting {
  feedback: Readonly<Record<string, number>>;
  chats: Readonly<Record<string, number>>;
}

/** A project's color: always the same one, from its name. */
function hueOf(name: string): number {
  let h = 0;
  for (const c of name.toLowerCase()) h = (h * 31 + c.charCodeAt(0)) % 360;
  return h;
}

/** A project's first letters on its color; the stack stands for all of them. */
function Mark({ project }: { project: string | null }) {
  if (project === null || project === NO_PROJECT) {
    return (
      <span className="am-project-mark" data-all aria-hidden>
        <IconStack2 size={16} stroke={2} />
      </span>
    );
  }
  const words = project.match(/\p{Lu}?[\p{Ll}\p{N}]+|\p{Lu}+/gu) ?? [project];
  const letters = words.slice(0, 2).map((w) => w[0]).join('').toUpperCase();
  return (
    <span className="am-project-mark" style={{ '--mark-hue': hueOf(project) } as React.CSSProperties} aria-hidden>
      {letters}
    </span>
  );
}

export function SiteProjectPicker({ waiting }: { waiting: ProjectWaiting }) {
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
  const site = useSiteProject();
  const page = useOpenPageProjects();
  const recent = useRecentProjects();
  const known = useKnownProjects();
  const [words, setWords] = useState('');
  const list = useRef<HTMLDivElement>(null);
  const combobox = useCombobox({
    onDropdownClose: () => {
      combobox.resetSelectedOption();
      setWords('');
    },
    onDropdownOpen: () => combobox.focusSearchInput(),
  });
  // It keeps its scroll while closed: start at the top again, where the recent ones are, once it shows.
  const opened = combobox.dropdownOpened;
  useEffect(() => {
    if (!opened) return;
    const frame = requestAnimationFrame(() => list.current?.scrollTo({ top: 0 }));
    return () => cancelAnimationFrame(frame);
  }, [opened]);
  // Enter takes the first match, once there's something typed to match.
  useEffect(() => void (words.trim() ? combobox.selectFirstOption() : combobox.resetSelectedOption()), [words]); // eslint-disable-line react-hooks/exhaustive-deps

  // What the page really shows: a link to one item, or a page that shows one project, can differ from the pick.
  const onPage = page.one !== undefined ? page.one : projectOnPage(pathname, search, site);
  const names = useMemo(
    () => mergeProjects(known.map((k) => k.project), page.projects, [site, onPage].filter((p): p is string => p !== null)),
    [known, page.projects, site, onPage],
  );
  const shown = spelledAs(onPage, names);
  const oneOnly = page.one !== undefined;
  const filtered = oneOnly || Boolean(PROJECT_ROUTES[pathname]);

  const pick = (value: string) => {
    combobox.closeDropdown();
    const project = value === ALL ? null : value;
    setSiteProject(project);
    const next = searchForProject(pathname, search, project);
    if (next !== null && next !== new URLSearchParams(search).toString()) void navigate({ pathname, search: next ? `?${next}` : '' }, { replace: true });
  };

  const needle = words.trim().toLowerCase();
  const matches = names.filter((n) => n.toLowerCase().includes(needle));
  // The ones picked lately on top, then those new this week, then the rest.
  const { recent: top, rest } = splitRecent(matches, recent);
  const others = projectChoices(rest, known, Date.now()).map((c) => (typeof c === 'string' ? null : c)).filter((c) => c !== null);
  const groups = [
    ...(top.length ? [{ group: 'Recent', items: top }] : []),
    ...(others.length ? others : top.length && rest.length ? [{ group: 'Other projects', items: rest }] : []),
  ];

  const option = (value: string, project: string | null, disabled = false) => {
    const active = shown === project;
    const asks = project ? countIn(waiting.feedback, project) : 0;
    const chats = project ? countIn(waiting.chats, project) : 0;
    return (
      <Combobox.Option key={value} value={value} active={active} disabled={disabled} className="am-project-option" data-current={active || undefined}>
        <Mark project={project} />
        <span className="am-project-option-name">{labelOf(project)}</span>
        {asks > 0 && (
          <Badge size="xs" color="red" aria-label={`${asks} waiting on you`}>
            {asks} waiting
          </Badge>
        )}
        {chats > 0 && (
          <Badge size="xs" variant="light" aria-label={`${chats} unread chats`}>
            {chats} unread
          </Badge>
        )}
        {active && <IconCheck size={16} stroke={2.5} aria-hidden />}
      </Combobox.Option>
    );
  };

  return (
    <Combobox store={combobox} onOptionSubmit={pick} width={320} position="bottom-end" shadow="lg" radius="md" withinPortal>
      <Combobox.Target targetType="button">
        <Tooltip label="The project every tab shows" openDelay={500} disabled={combobox.dropdownOpened}>
          <button
            type="button"
            className="am-project-picker"
            data-picked={shown !== null || undefined}
            data-open={combobox.dropdownOpened || undefined}
            onClick={() => combobox.toggleDropdown()}
            aria-label={`Project: ${labelOf(shown)}`}
          >
            <Mark project={shown} />
            <span className="am-project-picker-name">{labelOf(shown)}</span>
            <IconChevronDown className="am-project-picker-chevron" size={18} stroke={2.5} aria-hidden />
          </button>
        </Tooltip>
      </Combobox.Target>
      <Combobox.Dropdown>
        <Combobox.Search value={words} onChange={(e) => setWords(e.currentTarget.value)} placeholder="Find a project" aria-label="Find a project" />
        <Combobox.Options ref={list} mah={PROJECT_LIST.maxDropdownHeight} style={{ overflowY: 'auto' }}>
          {!needle && option(ALL, null, oneOnly)}
          {!needle && page.none && option(NO_PROJECT, NO_PROJECT)}
          {groups.length > 0
            ? groups.map((g) => (
                <Combobox.Group key={g.group} label={g.group}>
                  {g.items.map((p) => option(p, p))}
                </Combobox.Group>
              ))
            : matches.map((p) => option(p, p))}
          {matches.length === 0 && <Combobox.Empty>No project by that name</Combobox.Empty>}
        </Combobox.Options>
        {(oneOnly || !filtered) && (
          <Combobox.Footer>
            <Text size="xs" c="dimmed">
              {oneOnly ? 'This page shows one project at a time.' : "This page isn't filtered by project. Your pick applies on the tabs that are."}
            </Text>
          </Combobox.Footer>
        )}
      </Combobox.Dropdown>
    </Combobox>
  );
}
