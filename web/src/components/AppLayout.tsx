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
  Menu,
  Text,
  Tooltip,
} from '@mantine/core';
import { INSTRUCTIONS_UPDATED, INSTRUCTIONS_VERSION } from '@agent-manager-delux/shared';
import { IconChevronDown, IconLogout } from '@tabler/icons-react';
import { useEffect, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router';
import { FlashTargets } from '../lib/flash';
import { useRememberedFilters } from '../lib/urlState';
import { api, FEEDBACK_CHANGED_EVENT, LOGOUT_URL } from '../lib/api';
import { navItems, useNavTabs, type NavGroup, type NavTab } from '../lib/navTabs';
import { primePolling } from '../lib/usePolling';
import { useSiteTheme } from '../lib/siteTheme';
import { useMe } from './AuthGate';
import { Logo } from './Logo';
import { ThemeSwitch } from './ThemeSwitch';

const FEEDBACK_COUNT_MS = 20_000;

/**
 * How many feedback requests wait on you, for the tab's badge. Quiet on errors: the pages say when the API
 * is unreachable. Reloads on navigation and as soon as you answer, close or reopen a request. What it loads
 * is kept for the Feedback tab and the others that show requests.
 */
function useOpenFeedback(pathname: string): number {
  const [count, setCount] = useState(0);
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
          setCount(r.feedback.filter((f) => f.status === 'open').length);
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

export function AppLayout() {
  const me = useMe();
  const { pathname } = useLocation();
  const openFeedback = useOpenFeedback(pathname);
  const { headerTone } = useSiteTheme();
  const { visible } = useNavTabs();
  useRememberedFilters();

  return (
    <AppShell header={{ height: 127 }} padding={{ base: 'sm', sm: 'md' }}>
      <AppShell.Header withBorder={false} className="am-header" data-tone={headerTone}>
        <Box h="100%" style={{ display: 'flex', flexDirection: 'column', justifyContent: 'space-between' }}>
          {/* The logo sits close to the corner, as far from the top as from the left; the rest of the row stays centered. */}
          <Group h={82} pl={{ base: 6, sm: 8 }} pr={{ base: 'sm', sm: 'md' }} justify="space-between" wrap="nowrap" gap="sm">
            <Anchor component={Link} to="/" underline="never" c="inherit" aria-label="Agent Manager Delux" pt={{ base: 6, sm: 8 }} style={{ flexShrink: 0, alignSelf: 'flex-start', lineHeight: 0 }}>
              <Logo height={72} />
            </Anchor>
            <Group gap="xs" wrap="nowrap" miw={0}>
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
            {navItems(visible).map((item) =>
              item.kind === 'tab' ? (
                <NavLink key={item.tab.to} to={item.tab.to} end={item.tab.to === '/'} className="am-nav-link">
                  <span className="am-nav-inner">
                    <item.tab.icon className="am-nav-icon" size={16} stroke={1.75} aria-hidden />
                    <span className="am-nav-label" data-label={item.tab.label}>
                      {item.tab.label}
                    </span>
                    {item.tab.to === '/feedback' && <WaitingBadge count={openFeedback} />}
                  </span>
                </NavLink>
              ) : (
                <NavGroupMenu key={item.group.id} group={item.group} tabs={item.tabs} pathname={pathname} openFeedback={openFeedback} />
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
    </AppShell>
  );
}

/** How many feedback requests wait on you: a pill, not a circle, since a circle cuts off counts of two digits or more. */
function WaitingBadge({ count }: { count: number }) {
  if (count <= 0) return null;
  return (
    <Badge size="xs" color="red" radius="xl" px={5} miw={16} aria-label={`${count} waiting on you`} style={{ flexShrink: 0, overflow: 'visible' }}>
      {count > 99 ? '99+' : count}
    </Badge>
  );
}

/** Whether a tab is the page open now (or a page under it). */
function isCurrent(to: string, pathname: string): boolean {
  return to === '/' ? pathname === '/' : pathname === to || pathname.startsWith(`${to}/`);
}

/**
 * A group of tabs in the header: a menu that opens on hover or click. While one of its pages is open
 * it shows that page's name and icon, underlined like a tab, so you can see where you are.
 */
function NavGroupMenu({ group, tabs, pathname, openFeedback }: { group: NavGroup; tabs: NavTab[]; pathname: string; openFeedback: number }) {
  const navigate = useNavigate();
  const current = tabs.find((tab) => isCurrent(tab.to, pathname));
  const Icon = current?.icon ?? group.icon;
  const label = current?.label ?? group.label;
  const feedback = tabs.some((tab) => tab.to === '/feedback') ? openFeedback : 0;
  return (
    <Menu trigger="click-hover" openDelay={60} closeDelay={150} position="bottom-start" offset={2} shadow="md" withinPortal>
      <Menu.Target>
        <button
          type="button"
          className="am-nav-link am-nav-group"
          aria-current={current ? 'page' : undefined}
          aria-label={current ? `${group.label}: ${current.label}` : group.label}
        >
          <span className="am-nav-inner">
            <Icon className="am-nav-icon" size={16} stroke={1.75} aria-hidden />
            <span className="am-nav-label" data-label={label}>
              {label}
            </span>
            <WaitingBadge count={feedback} />
            <IconChevronDown className="am-nav-icon" size={14} stroke={2} aria-hidden />
          </span>
        </button>
      </Menu.Target>
      <Menu.Dropdown miw={180}>
        <Menu.Label>{group.label}</Menu.Label>
        {tabs.map((tab) => {
          const active = isCurrent(tab.to, pathname);
          return (
            <Menu.Item
              key={tab.to}
              component="a"
              href={tab.to}
              onClick={(event) => {
                // A plain click stays in the app; a middle or ctrl click opens a browser tab.
                if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) return;
                event.preventDefault();
                navigate(tab.to);
              }}
              leftSection={<tab.icon size={16} stroke={1.75} />}
              rightSection={tab.to === '/feedback' ? <WaitingBadge count={openFeedback} /> : undefined}
              fw={active ? 600 : undefined}
              aria-current={active ? 'page' : undefined}
              bg={active ? 'var(--mantine-color-default-hover)' : undefined}
            >
              {tab.label}
            </Menu.Item>
          );
        })}
      </Menu.Dropdown>
    </Menu>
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
