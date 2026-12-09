// What approvals are, what turning them on means, and how: opened from the approvals line on a
// session stopped on a prompt the site can't see (PermissionPrompts.tsx).

import { Anchor, Code, List, Modal, Stack, Text, Title } from '@mantine/core';
import { useState, type ReactNode } from 'react';

export interface ApprovalsHelpProps {
  machine: string;
  /** Messages are on there: the site can open the window that asks. */
  messages: boolean;
  /** What went wrong with the last ask, in one line, if anything did. */
  problem?: string | null;
  /** What the problem means and what to do next. */
  fix?: string | null;
}

/** Text that opens the explainer when clicked. */
export function ApprovalsLink({ children, c, size = 'sm', ...help }: ApprovalsHelpProps & { children: ReactNode; c?: string; size?: 'xs' | 'sm' }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Anchor component="button" type="button" size={size} c={c} td="underline" style={{ textAlign: 'left' }} onClick={() => setOpen(true)}>
        {children}
      </Anchor>
      <ApprovalsHelp {...help} opened={open} onClose={() => setOpen(false)} />
    </>
  );
}

export function ApprovalsHelp({ machine, messages, problem, fix, opened, onClose }: ApprovalsHelpProps & { opened: boolean; onClose: () => void }) {
  return (
    <Modal opened={opened} onClose={onClose} size="lg" title={<Text fw={600}>Approvals on {machine}</Text>}>
      <Stack gap="md">
        {problem && (
          <div>
            <Title order={5}>What went wrong</Title>
            <Text size="sm" c="orange">
              {problem}
            </Text>
            {fix && <Text size="sm">{fix}</Text>}
          </div>
        )}
        <div>
          <Title order={5}>What they do</Title>
          <Text size="sm">
            When a Claude Code session on {machine} stops to ask permission (to run a command, edit a file, use a tool), the prompt shows here, on its loop&apos;s card and on its page,
            with Approve and Deny. A question it asks you goes to the Feedback tab to answer. Without approvals, someone has to answer at {machine} itself, and a loop waits until they do.
          </Text>
        </div>
        <div>
          <Title order={5}>What turning them on means</Title>
          <List size="sm" spacing={4}>
            <List.Item>
              Anyone signed in to Agent Manager Delux as you can approve what {machine}&apos;s sessions ask to do, from anywhere. Keep that GitHub account as safe as the PC.
            </List.Item>
            <List.Item>
              You decide from the tool&apos;s name and its one-line description. The command and the file stay on {machine}: open the session when you need to see them.
            </List.Item>
            <List.Item>A question&apos;s text and its options do leave the PC, since they&apos;re written for you.</List.Item>
            <List.Item>The prompt stays open on {machine} too: whichever answer comes first wins.</List.Item>
            <List.Item>
              It&apos;s for {machine} only. It adds one hook to Claude Code&apos;s settings there, and sessions already open use it once they restart.
            </List.Item>
            <List.Item>
              To turn them off again, run <Code>agentctl install --no-approvals</Code> on {machine}.
            </List.Item>
          </List>
        </div>
        <div>
          <Title order={5}>How to turn them on</Title>
          {messages ? (
            <Text size="sm">
              Press <b>Turn on approvals on {machine}</b>. A window opens on {machine} that says what they do and asks Y or N. Nothing changes until someone there presses Y. Or run{' '}
              <Code>agentctl install --allow-approvals</Code> on {machine} yourself.
            </Text>
          ) : (
            <Text size="sm">
              Messages are off on {machine}, so this site can&apos;t open a window there to ask. On {machine}, run <Code>agentctl install --allow-approvals</Code>.
            </Text>
          )}
        </div>
      </Stack>
    </Modal>
  );
}
