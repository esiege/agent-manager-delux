// The sessions stopped on a prompt, waiting on you: the one source every page goes by. Loaded every
// few seconds by the app's layout, in the background too (slower), so a browser notification comes
// even while you're in another tab. An answer you give is followed until the session takes it.

import { blockedOn, isRunning, type AgentPermission, type BlockedResponse, type BlockedSession } from '@agent-manager-delux/shared';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api } from '../lib/api';
import { NOTHING_BLOCKED, dueNotices, type BlockedNow, type NoticesSent } from '../lib/blocked';
import { agentPath } from '../lib/labels';
import { notifyError, notifySuccess } from '../lib/notify';
import { serverNow, syncServerClock } from '../lib/time';

const VISIBLE_MS = 4000;
const HIDDEN_MS = 15_000;
/** After an answer: how often to look whether the PC took it, and when to say it hasn't. */
const FOLLOW_MS = 1500;
const FOLLOW_FOR_MS = 45_000;

interface BlockedValue extends BlockedNow {
  /** Longest waiting first. */
  list: readonly BlockedSession[];
  refresh: () => void;
  /** Follows an answer just given until the session took it, and says so, or why not. */
  follow: (agent: { id: string; name?: string; machine: string }, p: AgentPermission, messageId: string | undefined, action: 'approve' | 'deny') => void;
}

const EMPTY: BlockedValue = { ...NOTHING_BLOCKED, list: [], refresh: () => {}, follow: () => {} };
const BlockedContext = createContext<BlockedValue>(EMPTY);

export const useBlocked = () => useContext(BlockedContext);

// ---- Browser notifications ----

const SENT_KEY = 'am:blockedNotices';
const OFF_KEY = 'am:blockedNoticesOff';

export const canNotify = () => typeof window !== 'undefined' && 'Notification' in window;

export function noticesOn(): boolean {
  return canNotify() && Notification.permission === 'granted' && localStorage.getItem(OFF_KEY) === null;
}

/** Turns them on (the browser asks, the first time) or off, in this browser. Returns whether they're on. */
export async function setNotices(on: boolean): Promise<boolean> {
  if (!canNotify()) return false;
  if (!on) localStorage.setItem(OFF_KEY, '1');
  else if ((await Notification.requestPermission()) === 'granted') localStorage.removeItem(OFF_KEY);
  return noticesOn();
}

function readSent(): NoticesSent {
  try {
    return (JSON.parse(localStorage.getItem(SENT_KEY) ?? '{}') as NoticesSent) ?? {};
  } catch {
    return {};
  }
}

/** Sends the ones due. One tab at a time, so two open tabs don't both send it. */
async function sendNotices(blocked: readonly BlockedSession[]) {
  if (!noticesOn()) return;
  const run = () => {
    const { due, sent } = dueNotices(blocked, readSent(), serverNow());
    localStorage.setItem(SENT_KEY, JSON.stringify(sent));
    for (const { session, reminder } of due) {
      const n = new Notification(reminder ? `Still waiting on you: ${session.name}` : `${session.name} is waiting on you`, {
        body: blockedOn(session),
        tag: `blocked:${session.id}`,
      });
      n.onclick = () => {
        window.focus();
        window.location.assign(agentPath(session.id));
        n.close();
      };
    }
  };
  if (navigator.locks) await navigator.locks.request('am:blocked-notices', run);
  else run();
}

// ---- The provider ----

export function BlockedProvider({ children }: { children: ReactNode }) {
  const [data, setData] = useState<BlockedResponse | null>(null);
  const loadRef = useRef<() => void>(() => {});

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let controller: AbortController | undefined;
    async function load() {
      clearTimeout(timer);
      controller?.abort();
      const mine = new AbortController();
      controller = mine;
      try {
        const next = await api.blocked(mine.signal);
        if (mine.signal.aborted) return;
        syncServerClock(next.now);
        setData(next);
        await sendNotices(next.blocked).catch(() => {});
      } catch {
        // The pages say when the API is unreachable; the last list stays.
      }
      if (!mine.signal.aborted) timer = setTimeout(() => void load(), document.visibilityState === 'visible' ? VISIBLE_MS : HIDDEN_MS);
    }
    const onVisible = () => document.visibilityState === 'visible' && void load();
    loadRef.current = () => void load();
    void load();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearTimeout(timer);
      controller?.abort();
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);

  const refresh = useCallback(() => loadRef.current(), []);

  const follow = useCallback<BlockedValue['follow']>(
    (agent, p, messageId, action) => {
      refresh();
      if (!messageId) return;
      const who = agent.name || agent.id;
      const what = action === 'approve' ? 'approval' : 'denial';
      const until = Date.now() + FOLLOW_FOR_MS;
      const failed = (why: string) => notifyError(new Error(why), `Your ${what} didn't reach ${who}`);
      const look = async () => {
        try {
          const { agent: now, messages } = await api.agent(agent.id);
          const m = messages?.find((x) => x.id === messageId);
          if (m?.status === 'delivered') {
            refresh();
            notifySuccess(action === 'approve' ? `${who} took your approval and goes on` : `${who} took your denial`);
            return;
          }
          if (m && m.status !== 'pending') {
            refresh();
            return failed(m.reason ?? 'Nothing picked it up in time.');
          }
          if (!isRunning(now.effectiveState)) {
            refresh();
            return failed('The session ended before it could take it.');
          }
        } catch {
          // Asked again below.
        }
        if (Date.now() < until) setTimeout(() => void look(), FOLLOW_MS);
        else failed(`${agent.machine} hasn't picked it up. Check that it's on and online, or answer the prompt there.`);
      };
      setTimeout(() => void look(), FOLLOW_MS);
    },
    [refresh],
  );

  const value = useMemo<BlockedValue>(() => {
    const list = data?.blocked ?? [];
    return { list, byId: new Map(list.map((b) => [b.id, b])), at: data?.now ?? null, refresh, follow };
  }, [data, refresh, follow]);
  return <BlockedContext.Provider value={value}>{children}</BlockedContext.Provider>;
}
