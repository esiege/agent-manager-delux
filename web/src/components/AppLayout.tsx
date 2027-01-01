// The shell: title, tabs across the top, who is signed in, the theme switch and sign-out.

import {
  ActionIcon,
  Anchor,
  AppShell,
  Badge,
  Box,
  Button,
  Container,
  Group,
  Text,
  Tooltip,
} from '@mantine/core';
import { INSTRUCTIONS_UPDATED, INSTRUCTIONS_VERSION } from '@agent-manager-delux/shared';
import { IconChevronDown, IconChevronRight, IconHandStop, IconLogout } from '@tabler/icons-react';
import { useEffect, useMemo, useState } from 'react';
import { Link, NavLink, Outlet, useLocation } from 'react-router';
import { BlockedProvider, useBlocked } from '../hooks/useBlocked';
import { resumeAssetMove } from '../lib/assetMover';
import { resumeYouTubeQueue } from '../lib/youtubeQueue';
import { FlashTargets, flashState } from '../lib/flash';
import { useRememberedFilters } from '../lib/urlState';
import { api, CHAT_CHANGED_EVENT, FEEDBACK_CHANGED_EVENT, LOGOUT_URL } from '../lib/api';
import { navItems, useNavTabs, type NavGroup, type NavGroupId, type NavTab } from '../lib/navTabs';
import { primePolling } from '../lib/usePolling';
import { countIn, NO_PROJECT, useSiteProject } from '../lib/siteProject';
import { useSiteTheme } from '../lib/siteTheme';
import { useMe } from './AuthGate';
import { BLOCKED_ID } from './BlockedSessions';
import { Logo } from './Logo';
import { OfflineSyncCorner } from './OfflineSync';
import { SiteProjectPicker } from './SiteProjectPicker';
import { ThemeSwitch } from './ThemeSwitch';
import { useMediaQuery } from '@mantine/hooks';

/** The header's height on a phone: a smaller logo row over the tabs. */
const HEADER_PHONE = 112;

const FEEDBACK_COUNT_MS = 20_000;

/** How many wait on you, in all and by project. */
interface Waiting {
  count: number;
  projects: Readonly<Record<string, number>>;
}
const NONE_WAITING: Waiting = { count: 0, projects: {} };

/**
 * How many feedback requests wait on you, for the tab's badge. Quiet on errors: the pages say when the API
 * is unreachable. Reloads on navigation and as soon as you answer, close or reopen a request. What it loads
 * is kept for the Feedback tab and the others that show requests.
 */
function useOpenFeedback(pathname: string): Waiting {
  const [count, setCount] = useState<Waiting>(NONE_WAITING);
  useEffect(() => {
    const controller = new AbortController();
    // Only the latest load counts: an older poll that lands after an answer must not bring the old number back.
    let latest = 0;
    const load = () => {
      if (document.visibilityState !== 'visible') return;
      const mine = ++latest;
      api
        .feedback(controller.signal)
        .then((r) => {
          if (mine !== latest) return;
          const projects: Record<string, number> = {};
          const open = r.feedback.filter((f) => f.status === 'open');
          for (const f of open) if (f.project) projects[f.project] = (projects[f.project] ?? 0) + 1;
          setCount({ count: open.length, projects });
          // The same list the Feedback tab polls: it opens with this at once.
          primePolling('feedback', r);
        })
        .catch(() => {});
    };
    load();
    const timer = setInterval(load, FEEDBACK_COUNT_MS);
    document.addEventListener('visibilitychange', load);
    window.addEventListener(FEEDBACK_CHANGED_EVENT, load);
    return () => {
      controller.abort();
      clearInterval(timer);
      document.removeEventListener('visibilitychange', load);
      window.removeEventListener(FEEDBACK_CHANGED_EVENT, load);
    };
  }, [pathname]);
  return count;
}

/** How many chats have an answer you haven't read, for the Chat tab's badge; reloads at once when you read one. */
function useUnreadChats(pathname: string): Waiting {
  const [count, setCount] = useState<Waiting>(NONE_WAITING);
  useEffect(() => {
    const controller = new AbortController();
    let latest = 0;
    const load = () => {
      if (document.visibilityState !== 'visible') return;
      const mine = ++latest;
      api
        .unreadChats(controller.signal)
        .then((r) => mine === latest && setCount({ count: r.count, projects: r.projects }))
        .catch(() => {});
    };
    load();
    const timer = setInterval(load, FEEDBACK_COUNT_MS);
    document.addEventListener('visibilitychange', load);
    window.addEventListener(CHAT_CHANGED_EVENT, load);
    return () => {
      controller.abort();
      clearInterval(timer);
      document.removeEventListener('visibilitychange', load);
      window.removeEventListener(CHAT_CHANGED_EVENT, load);
    };
  }, [pathname]);
  return count;
}

/** How many sessions are stopped waiting on you, first in the tabs on every page: opens them on the Overview. Its own count, not one of Feedback's. */
function BlockedLink() {
  const { list } = useBlocked();
  if (list.length === 0) return null;
  return (
    <Link to="/" state={flashState([BLOCKED_ID])} className="am-nav-blocked" aria-label={`${list.length} ${list.length === 1 ? 'session is' : 'sessions are'} stopped, waiting on you: see ${list.length === 1 ? 'it' : 'them'} on the Overview`}>
      <IconHandStop size={14} aria-hidden />
      {list.length} blocked
    </Link>
  );
}

export function AppLayout() {
  // A move of the assets to Drive carries on, whichever page the site opens on.
  useEffect(resumeAssetMove, []);
  useEffect(resumeYouTubeQueue, []);
  return (
    <BlockedProvider>
      <Shell />
    </BlockedProvider>
  );
}

function Shell() {
  const me = useMe();
  const { pathname } = useLocation();
  const { count: feedbackTotal, projects: feedbackIn } = useOpenFeedback(pathname);
  const { count: chatTotal, projects: chatsIn } = useUnreadChats(pathname);
  // With a project picked, the badges count what waits in it, as the tabs show; the picker's list has the others'.
  const site = useSiteProject();
  const one = site === NO_PROJECT ? null : site;
  const feedbackCount = one === null ? feedbackTotal : countIn(feedbackIn, one);
  const chatCount = one === null ? chatTotal : countIn(chatsIn, one);
  const waiting = useMemo(() => ({ feedback: feedbackIn, chats: chatsIn }), [feedbackIn, chatsIn]);
  // The tabs' badges: what waits on you there.
  const openFeedback = useMemo<Badges>(() => ({ '/feedback': feedbackCount, '/chat': chatCount }), [feedbackCount, chatCount]);
  const { headerTone } = useSiteTheme();
  const { visible } = useNavTabs();
  const items = navItems(visible);
  // Any groups can be open at once, and stay so in this browser; going to a page opens its group.
  const currentGroup = items.find((item) => item.kind === 'group' && item.tabs.some((tab) => isCurrent(tab.to, pathname)));
  const currentGroupId = currentGroup?.kind === 'group' ? currentGroup.group.id : null;
  const [openGroups, setOpenGroups] = useState<NavGroupId[]>(loadOpenGroups);
  const changeOpen = (next: NavGroupId[]) => {
    setOpenGroups(next);
    saveOpenGroups(next);
  };
  useEffect(() => {
    if (currentGroupId) setOpenGroups((open) => (open.includes(currentGroupId) ? open : (saveOpenGroups([...open, currentGroupId]), [...open, currentGroupId])));
  }, [currentGroupId, pathname]);
  useRememberedFilters();
  const phone = useMediaQuery('(max-width: 48em)') ?? false;
  // On a narrow screen the row of tabs scrolls sideways: keep the open page's tab in sight.
  useEffect(() => {
    const active = document.querySelector<HTMLElement>('.am-nav .am-nav-link.active');
    active?.scrollIntoView({ block: 'nearest', inline: 'center' });
  }, [pathname, openGroups]);

  return (
    <AppShell header={{ height: { base: HEADER_PHONE, sm: 140 } }} padding={{ base: 'sm', sm: 'md' }}>
      <AppShell.Header withBorder={false} className="am-header" data-tone={headerTone}>
        <Box h="100%" style={{ display: 'flex', flexDirection: 'column', justifyContent: 'space-between' }}>
          {/* The logo sits close to the corner, as far from the top as from the left; the rest of the row stays centered. */}
          <Group h={{ base: HEADER_PHONE - 58, sm: 82 }} pl={{ base: 6, sm: 8 }} pr={{ base: 'sm', sm: 'md' }} justify="space-between" wrap="nowrap" gap="sm">
            <Anchor component={Link} to="/" underline="never" c="inherit" aria-label="Agent Manager Delux" pt={{ base: 6, sm: 8 }} style={{ flexShrink: 0, alignSelf: 'flex-start', lineHeight: 0 }}>
              <Logo height={phone ? 48 : 72} />
            </Anchor>
            <Group gap="xs" wrap="nowrap" miw={0} justify="flex-end" style={{ flex: 1 }}>
              <SiteProjectPicker waiting={waiting} />
              <Text size="sm" c="dimmed" truncate="end" maw={240} visibleFrom="sm" title={`Signed in as ${me.login}`}>
                {me.login}
              </Text>
              <ThemeSwitch />
              <Button
                component="a"
                href={LOGOUT_URL}
                variant="default"
                leftSection={<IconLogout size={16} />}
                visibleFrom="sm"
              >
                Sign out
              </Button>
              <Tooltip label="Sign out">
                <ActionIcon component="a" href={LOGOUT_URL} variant="default" size="lg" aria-label="Sign out" hiddenFrom="sm">
                  <IconLogout size={18} />
                </ActionIcon>
              </Tooltip>
            </Group>
          </Group>
          <nav className="am-nav" aria-label="Sections">
            <BlockedLink />
            {items.map((item) =>
              item.kind === 'tab' ? (
                <TabLink key={item.tab.to} tab={item.tab} openFeedback={openFeedback} />
              ) : (
                <NavGroupSection
                  key={item.group.id}
                  group={item.group}
                  tabs={item.tabs}
                  pathname={pathname}
                  openFeedback={openFeedback}
                  open={openGroups.includes(item.group.id)}
                  onToggle={() =>
                    changeOpen(openGroups.includes(item.group.id) ? openGroups.filter((g) => g !== item.group.id) : [...openGroups, item.group.id])
                  }
                />
              ),
            )}
          </nav>
        </Box>
      </AppShell.Header>
      <AppShell.Main>
        <Container fluid maw={1600} px={0}>
          <Outlet />
        </Container>
        <FlashTargets />
      </AppShell.Main>
      <VersionTag />
      <OfflineSyncCorner />
    </AppShell>
  );
}

/** How many feedback requests wait on you: a pill, not a circle, since a circle cuts off counts of two digits or more. */
function WaitingBadge({ count, label = 'waiting on you' }: { count: number; label?: string }) {
  if (count <= 0) return null;
  return (
    <Badge size="xs" color="red" radius="xl" px={5} miw={16} aria-label={`${count} ${label}`} style={{ flexShrink: 0, overflow: 'visible' }}>
      {count > 99 ? '99+' : count}
    </Badge>
  );
}

const OPEN_GROUPS_KEY = 'am:navOpenGroups';

/** The header groups open in this browser. */
function loadOpenGroups(): NavGroupId[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(OPEN_GROUPS_KEY) ?? '[]');
    return Array.isArray(saved) ? saved.filter((g): g is NavGroupId => typeof g === 'string') : [];
  } catch {
    return [];
  }
}

function saveOpenGroups(groups: NavGroupId[]) {
  try {
    localStorage.setItem(OPEN_GROUPS_KEY, JSON.stringify(groups));
  } catch {
    // Private mode: open for this page only.
  }
}

/** Whether a tab is the page open now (or a page under it). */
function isCurrent(to: string, pathname: string): boolean {
  return to === '/' ? pathname === '/' : pathname === to || pathname.startsWith(`${to}/`);
}

/** One tab in the header row. */
/** Each tab's badge count, by its path. */
type Badges = Record<string, number>;

function TabLink({ tab, openFeedback }: { tab: NavTab; openFeedback: Badges }) {
  return (
    <NavLink to={tab.to} end={tab.to === '/'} className="am-nav-link">
      <span className="am-nav-inner">
        <tab.icon className="am-nav-icon" size={16} stroke={1.75} aria-hidden />
        <span className="am-nav-label" data-label={tab.label}>
          {tab.label}
        </span>
        <WaitingBadge count={openFeedback[tab.to] ?? 0} label={tab.to === '/chat' ? 'unread' : undefined} />
      </span>
    </NavLink>
  );
}

/**
 * A group of tabs in the header. Closed, it's one tab with the group's name (or the open page's,
 * when that page is in it). Open, its name sits small above its tabs, and pressing it closes it.
 */
function NavGroupSection({
  group,
  tabs,
  pathname,
  openFeedback,
  open,
  onToggle,
}: {
  group: NavGroup;
  tabs: NavTab[];
  pathname: string;
  openFeedback: Badges;
  open: boolean;
  onToggle: () => void;
}) {
  const current = tabs.find((tab) => isCurrent(tab.to, pathname));
  const feedback = tabs.reduce((n, tab) => n + (openFeedback[tab.to] ?? 0), 0);
  const id = `am-nav-group-${group.id}`;
  if (open) {
    return (
      <div className="am-nav-section" data-open>
        <button type="button" className="am-nav-caption" aria-expanded aria-controls={id} onClick={onToggle} title={`Close ${group.label}`}>
          {group.label}
          <IconChevronDown size={11} stroke={2.25} aria-hidden />
        </button>
        <div id={id} className="am-nav-group-tabs" role="group" aria-label={group.label}>
          {tabs.map((tab) => (
            <TabLink key={tab.to} tab={tab} openFeedback={openFeedback} />
          ))}
        </div>
      </div>
    );
  }
  // Closed, a group goes by its own name (Setup, not Instructions), lit when one of its pages is open.
  const label = group.label;
  const Icon = group.icon;
  return (
    <div className="am-nav-section">
      <button
        type="button"
        className="am-nav-link am-nav-group"
        aria-expanded={false}
        aria-controls={id}
        aria-current={current ? 'page' : undefined}
        onClick={onToggle}
        title={current ? `${group.label} (${current.label} is open): open its tabs` : undefined}
      >
        <span className="am-nav-inner">
          <Icon className="am-nav-icon" size={16} stroke={1.75} aria-hidden />
          <span className="am-nav-label" data-label={label}>
            {label}
          </span>
          <WaitingBadge count={feedback} />
          <IconChevronRight className="am-nav-icon" size={14} stroke={2} aria-hidden />
        </span>
      </button>
    </div>
  );
}

/** The release version, small in the bottom corner, as on the Releases tab; it opens this site's releases. */
function VersionTag() {
  const built = new Date(__BUILD_DATE__).toLocaleString();
  return (
    <Tooltip
      label={`Agent Manager Delux v${__APP_VERSION__} · build ${__BUILD_COMMIT__}, ${built} · agent instructions version ${INSTRUCTIONS_VERSION} (${INSTRUCTIONS_UPDATED}). Opens its releases.`}
      openDelay={300}
      position="top-end"
      multiline
      maw={320}
    >
      <Anchor
        component={Link}
        to={`/releases?game=${encodeURIComponent('Agent Manager Delux')}`}
        className="am-version-tag"
        underline="never"
        aria-label={`Version ${__APP_VERSION__}: see its releases`}
      >
        v{__APP_VERSION__}
      </Anchor>
    </Tooltip>
  );
}
