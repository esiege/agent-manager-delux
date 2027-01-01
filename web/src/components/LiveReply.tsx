// Under a comment or a message a working session has and hasn't answered: what it thinks and does with
// it, as the Chat tab shows an answer on its way. It goes once the answer is in or the session's turn is over.

import { LIVE_MS, type LiveResponse } from '@agent-manager-delux/shared';
import { Box, Text } from '@mantine/core';
import { useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
import { Answer, AnswerSoFar, plainChatText } from './ChatParts';
import { CopyIcon } from './Copy';

/** How often it's asked: while the session works on it, and while it hasn't read it yet. */
const WORKING_MS = 1000;
const WAITING_MS = 3000;

/** The messages to show this for: sent lately, not answered; once each, under the last comment it took. */
export function liveMessages(comments: readonly { id: string; messageId?: string; answered: boolean; sentAt: string | null }[], now: number): Map<string, string> {
  const last = new Map<string, string>();
  for (const c of comments) if (c.messageId && !c.answered && c.sentAt && now - Date.parse(c.sentAt) < LIVE_MS) last.set(c.messageId, c.id);
  return new Map([...last].map(([message, comment]) => [comment, message]));
}

export function LiveReply({ messageId, who, project, onOver }: { messageId: string; who: string; project: string; onOver: () => void }) {
  const [now, setNow] = useState<LiveResponse | null>(null);
  const over = useRef(onOver);
  over.current = onOver;
  useEffect(() => {
    const stop = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = () => {
      let next = WAITING_MS;
      const again = () => {
        if (!stop.signal.aborted && next) timer = setTimeout(tick, next);
      };
      if (document.visibilityState !== 'visible') return again();
      api
        .messageLive(messageId, stop.signal)
        .then((r) => {
          if (stop.signal.aborted) return;
          // Over: what it wrote stays until the page has the answer.
          setNow((was) => (r.live || r.failed || !was?.text ? r : was));
          next = r.live ? (r.read ? WORKING_MS : WAITING_MS) : 0;
          if (!r.live) over.current();
        })
        .catch(() => undefined)
        .finally(again);
    };
    tick();
    return () => {
      stop.abort();
      clearTimeout(timer);
    };
  }, [messageId]);
  if (!now) return null;
  if (now.failed)
    return (
      <Text size="xs" c="red">
        It didn’t get to {who}: {now.failed}
      </Text>
    );
  if (!now.live && !now.text) return null;
  return <AnswerSoFar text={now.text} status={!now.read ? `Waiting for ${who} to read it…` : `${who} is working on it…`} steps={now.steps} project={project} />;
}

/** An agent's answer that's in, with a button to copy it. */
export function AgentAnswer({ text, refs, project }: { text: string; refs?: Parameters<typeof Answer>[0]['message']['refs']; project: string }) {
  return (
    <Box className="am-chat-row" style={{ overflowWrap: 'anywhere' }}>
      <Answer message={{ text, refs }} project={project} />
      <span className="am-chat-copy">
        <CopyIcon value={plainChatText({ text, refs })} label="Copy the answer" size="xs" />
      </span>
    </Box>
  );
}
