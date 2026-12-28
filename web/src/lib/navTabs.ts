// The header's tabs, and this browser's order for them and which ones it hides (Settings, "Header tabs").
// Most sit in groups, each a menu in the header, so the row fits; a group with one tab showing is a plain tab.

import {
  IconAdjustmentsHorizontal,
  IconPlug,
  IconBriefcase,
  IconCalendarEvent,
  IconChartHistogram,
  IconCompass,
  IconFolderPlus,
  IconGauge,
  IconKey,
  IconLayoutDashboard,
  IconLayoutKanban,
  IconLibraryPhoto,
  IconLock,
  IconMessageQuestion,
  IconMessages,
  IconRadar2,
  IconChartPie,
  IconSettings,
  IconTestPipe,
  IconHistory,
  IconHourglassHigh,
  IconRepeat,
  IconRobot,
  IconRocket,
  IconUsers,
  type Icon,
} from '@tabler/icons-react';
import { useMemo, useSyncExternalStore } from 'react';

export type NavGroupId = 'work' | 'agents' | 'usage' | 'setup';

export interface NavGroup {
  id: NavGroupId;
  label: string;
  icon: Icon;
}

export const NAV_GROUPS: Record<NavGroupId, NavGroup> = {
  work: { id: 'work', label: 'Work', icon: IconBriefcase },
  agents: { id: 'agents', label: 'Agents', icon: IconRobot },
  usage: { id: 'usage', label: 'Usage', icon: IconChartPie },
  setup: { id: 'setup', label: 'Setup', icon: IconSettings },
};

export interface NavTab {
  to: string;
  label: string;
  icon: Icon;
  /** The header menu it sits in; none for the few that stay tabs of their own. */
  group?: NavGroupId;
}

/** The built-in order. */
export const TABS: readonly NavTab[] = [
  { to: '/', label: 'Overview', icon: IconRadar2 },
  { to: '/dashboard', label: 'Dashboard', icon: IconLayoutDashboard },
  { to: '/chat', label: 'Chat', icon: IconMessages },
  { to: '/tasks', label: 'Tasks', icon: IconLayoutKanban, group: 'work' },
  { to: '/feedback', label: 'Feedback', icon: IconMessageQuestion, group: 'work' },
  { to: '/releases', label: 'Releases', icon: IconRocket, group: 'work' },
  { to: '/tests', label: 'Tests', icon: IconTestPipe, group: 'work' },
  { to: '/connectors', label: 'Connectors', icon: IconPlug, group: 'work' },
  { to: '/assets', label: 'Assets', icon: IconLibraryPhoto, group: 'work' },
  { to: '/agents', label: 'Agents', icon: IconRobot, group: 'agents' },
  { to: '/loops', label: 'Loops', icon: IconRepeat, group: 'agents' },
  { to: '/locks', label: 'Locks', icon: IconLock, group: 'agents' },
  { to: '/retros', label: 'Retro', icon: IconHistory, group: 'agents' },
  { to: '/events', label: 'Events', icon: IconCalendarEvent, group: 'agents' },
  { to: '/subscriptions', label: 'Subscriptions', icon: IconUsers, group: 'usage' },
  { to: '/reporting', label: 'Reporting', icon: IconChartHistogram, group: 'usage' },
  { to: '/performance', label: 'Runtime', icon: IconGauge, group: 'usage' },
  { to: '/bottlenecks', label: 'Bottlenecks', icon: IconHourglassHigh, group: 'usage' },
  { to: '/new-project', label: 'New project', icon: IconFolderPlus, group: 'setup' },
  { to: '/instructions', label: 'Instructions', icon: IconCompass, group: 'setup' },
  { to: '/keys', label: 'Keys', icon: IconKey, group: 'setup' },
  { to: '/settings', label: 'Settings', icon: IconAdjustmentsHorizontal, group: 'setup' },
];

/** One place in the header row: a tab, or a group's menu holding its showing tabs in the picked order. */
export type NavItem = { kind: 'tab'; tab: NavTab } | { kind: 'group'; group: NavGroup; tabs: NavTab[] };

/** The header row for the showing tabs. A group sits where its first showing tab would; with one tab showing, it is that tab. */
export function navItems(visible: readonly NavTab[]): NavItem[] {
  const items: NavItem[] = [];
  const groups = new Map<NavGroupId, NavTab[]>();
  for (const tab of visible) {
    if (!tab.group) {
      items.push({ kind: 'tab', tab });
      continue;
    }
    const members = groups.get(tab.group);
    if (members) members.push(tab);
    else {
      const list = [tab];
      groups.set(tab.group, list);
      items.push({ kind: 'group', group: NAV_GROUPS[tab.group], tabs: list });
    }
  }
  return items.map((item) => (item.kind === 'group' && item.tabs.length === 1 ? { kind: 'tab', tab: item.tabs[0]! } : item));
}

/** Settings always shows: it's the way back to the hidden ones. */
export const ALWAYS_SHOWN = '/settings';

const KEY = 'am:navTabs';

interface Saved {
  /** Tab paths, in the order picked. A tab added since then sits where the built-in order puts it. */
  order: string[];
  hidden: string[];
}

const EMPTY: Saved = { order: [], hidden: [] };

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}

function load(): Saved {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(KEY) ?? 'null');
    if (raw && typeof raw === 'object') {
      const saved = raw as Record<string, unknown>;
      return { order: strings(saved.order), hidden: strings(saved.hidden) };
    }
  } catch {
    // No storage, or something else's value under the key: the built-in tabs.
  }
  return EMPTY;
}

let state = load();
const listeners = new Set<() => void>();

function commit(next: Saved): void {
  state = next;
  try {
    if (next.order.length === 0 && next.hidden.length === 0) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // Private mode or a full disk: the change lasts for this page only.
  }
  listeners.forEach((listener) => listener());
}

if (typeof window !== 'undefined') {
  // Another browser tab changed them.
  window.addEventListener('storage', (event) => {
    if (event.key !== null && event.key !== KEY) return;
    state = load();
    listeners.forEach((listener) => listener());
  });
}

/** Every tab in the picked order. A tab the saved order doesn't know goes after its built-in neighbor. */
function ordered(saved: Saved): NavTab[] {
  const known = new Map(TABS.map((tab) => [tab.to, tab]));
  const result: NavTab[] = [];
  for (const to of saved.order) {
    const tab = known.get(to);
    if (tab && !result.includes(tab)) result.push(tab);
  }
  TABS.forEach((tab, index) => {
    if (result.includes(tab)) return;
    const before = index > 0 ? result.indexOf(TABS[index - 1]!) : -1;
    result.splice(before + 1, 0, tab);
  });
  return result;
}

/** Puts a tab at a place in the list (0 is first). */
export function moveTab(to: string, index: number): void {
  const order = ordered(state).map((tab) => tab.to);
  const from = order.indexOf(to);
  const target = Math.min(order.length - 1, Math.max(0, index));
  if (from < 0 || from === target) return;
  order.splice(from, 1);
  order.splice(target, 0, to);
  commit({ ...state, order });
}

export function setTabHidden(to: string, hidden: boolean): void {
  if (to === ALWAYS_SHOWN) return;
  const rest = state.hidden.filter((path) => path !== to);
  commit({ ...state, hidden: hidden ? [...rest, to] : rest });
}

/** Back to the built-in order, with every tab showing. */
export function resetTabs(): void {
  commit(EMPTY);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export interface NavTabsState {
  /** Every tab, in the picked order. */
  tabs: NavTab[];
  /** The ones the header shows. */
  visible: NavTab[];
  isHidden: (to: string) => boolean;
  /** Whether anything differs from the built-in tabs. */
  changed: boolean;
}

export function useNavTabs(): NavTabsState {
  const saved = useSyncExternalStore(subscribe, () => state);
  return useMemo(() => {
    const tabs = ordered(saved);
    const isHidden = (to: string) => to !== ALWAYS_SHOWN && saved.hidden.includes(to);
    return {
      tabs,
      visible: tabs.filter((tab) => !isHidden(tab.to)),
      isHidden,
      changed: tabs.some((tab, index) => tab !== TABS[index] || isHidden(tab.to)),
    };
  }, [saved]);
}
