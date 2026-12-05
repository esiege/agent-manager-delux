// One agent on the Dashboard: a clickable panel with its state, what wants the owner, what it's
// doing and the loop it runs. How much it shows depends on its size, through the container
// queries in styles.css. Its questions, prompts and loops each go to their own page, highlighted.

import { lostLoopRun, shownLoopStatus, unfinishedReason, type AgentView, type Feedback, type LoopView } from '@agent-manager-delux/shared';
import { ActionIcon, Tooltip } from '@mantine/core';
import { IconEyeOff, IconHandStop, IconMessageQuestion, IconRepeat } from '@tabler/icons-react';
import type { CSSProperties, KeyboardEvent, MouseEvent, ReactNode } from 'react';
import { Link, useNavigate } from 'react-router';
import type { AgentGroup } from '../lib/agents';
import { formatSpan, groupTokens, loopsJump, pendingPermissions, questionsJump, stateSince, type Jump } from '../lib/dashboard';
import { flashState } from '../lib/flash';
import { agentModel, agentPath, modelLabel, plural, promptText, STATE_COLOR, STATE_LABEL } from '../lib/labels';
import { formatCount } from '../lib/reporting';
import { useSince } from '../lib/time';
import { RelativeTime } from './Time';

function cx(...names: (string | false | null | undefined)[]): string {
  return names.filter(Boolean).join(' ');
}

/** Machine, sessions, threads, tokens: shown only on larger tiles, each followed by a separator. */
function FootExtra({ children }: { children: ReactNode }) {
  return (
    <span className="am-tile-extra">
      <span className="am-tile-extra-text">{children}</span>
      <span aria-hidden="true">·</span>
    </span>
  );
}

/**
 * A part of the tile that goes to a page of its own and highlights what it points at there. It can't
 * be a link inside the tile's link, so it acts as one: a click, Enter, or a middle or Ctrl click for a new tab.
 */
function Jumper({ jump, label, className, title, children }: { jump: Jump; label: string; className: string; title?: string; children: ReactNode }) {
  const navigate = useNavigate();
  const go = (e: MouseEvent | KeyboardEvent, newTab: boolean) => {
    e.preventDefault();
    e.stopPropagation();
    if (newTab) window.open(jump.to, '_blank', 'noopener');
    else navigate(jump.to, { state: flashState(jump.flash) });
  };
  return (
    <span
      role="link"
      tabIndex={0}
      aria-label={label}
      title={title ?? label}
      className={cx('am-tile-jump', className)}
      onClick={(e) => go(e, e.ctrlKey || e.metaKey || e.shiftKey)}
      onAuxClick={(e) => e.button === 1 && go(e, true)}
      onKeyDown={(e) => e.key === 'Enter' && go(e, e.ctrlKey || e.metaKey)}
    >
      {children}
    </span>
  );
}

/** Whether the latest finished-work report belongs to what the agent is showing now. */
export function currentResult(lead: AgentView): AgentView['result'] {
  const { result, turn } = lead;
  if (!result) return null;
  if (!turn || Date.parse(result.at) >= Date.parse(turn.startedAt)) return result;
  return lead.effectiveState === 'idle' || lead.effectiveState === 'stopped' ? result : null;
}

/** The loop it runs, and what that loop says it's doing now. */
function LoopLine({ loop }: { loop: LoopView }) {
  const run = loop.runs[0];
  // A run its session lost isn't going on, whatever it last said: it shows how long nothing came in for it.
  const lost = lostLoopRun(loop, Date.now());
  const inRun = run !== undefined && run.endedAt === null && !lost;
  const since = useSince(lost ? lost.lastWord : inRun ? (loop.status?.since ?? run.startedAt) : loop.lastRunAt, formatSpan);
  const name = loop.title || loop.name;
  return (
    <Jumper jump={loopsJump([loop])} label={`${name}: open it on the Loops tab`} className={cx('am-tile-loop', inRun && 'am-tile-loop-live')}>
      <IconRepeat size="1em" aria-hidden="true" style={{ flex: 'none' }} />
      <span className="am-tile-loop-name">{name}</span>
      {lost ? (
        <span className="am-tile-loop-next">not reporting{since && since !== 'now' ? ` · ${since}` : ''}</span>
      ) : inRun ? (
        <span className="am-tile-loop-status">
          {loop.status ? shownLoopStatus(loop.status.name) : 'Running'} · {since}
        </span>
      ) : (
        <span className="am-tile-loop-next">between runs{since && since !== 'now' ? ` · last ${since} ago` : ''}</span>
      )}
    </Jumper>
  );
}

interface AgentTileProps {
  group: AgentGroup;
  flashing: boolean;
  /** The active loops its sessions run, the one in a run first. */
  loops?: LoopView[];
  /** Questions it asked on the Feedback tab that wait for an answer. */
  questions?: Feedback[];
  /** Hides the agent's sessions. */
  onHide?: () => void;
}

export function AgentTile({ group, flashing, loops = [], questions = [], onHide }: AgentTileProps) {
  const { lead } = group;
  const state = lead.effectiveState;
  const color = STATE_COLOR[state];
  const unfinished = unfinishedReason(lead);
  const result = currentResult(lead);
  const threads = group.instances.reduce((n, i) => n + i.runningChildren, 0);
  const prompts = group.instances.flatMap(pendingPermissions);
  // The session that asked first: its page has the prompts to answer.
  const asking = group.instances.find((i) => pendingPermissions(i).length > 0);
  // When it last did something: heartbeats move lastSeen but not lastReportAt.
  const lastActive = group.instances.reduce((m, i) => (i.lastReportAt > m ? i.lastReportAt : m), lead.lastReportAt);
  // Idle between its loop's runs: the Dashboard counts that as working, but nothing runs right now.
  const betweenRuns = state === 'working' && loops.length > 0 && !group.instances.some((i) => i.turn && !i.turn.endedAt) && !loops.some((l) => l.runs[0]?.endedAt === null);
  const span = useSince(betweenRuns ? (loops[0]!.lastRunAt ?? stateSince(lead)) : stateSince(lead), formatSpan);
  // Tint the panels that want the owner, so they stand out at a glance.
  const wantsOwner = state === 'waiting' || state === 'failed' || prompts.length > 0;
  const tinted = wantsOwner || unfinished !== null;
  // The task, or failing that the low-level activity, dimmed.
  const doing = lead.task || lead.activity;
  const model = agentModel(lead);
  const tokens = groupTokens(group);
  const prompt = promptText(lead.prompt);
  const nothingYet = !lead.story && !doing && !prompt && !result && !unfinished && loops.length === 0;
  const tint = state === 'waiting' || prompts.length > 0 ? 'yellow' : state === 'failed' ? 'red' : 'orange';

  return (
    <div className="am-tile-wrap">
      <Link
        to={agentPath(lead.id)}
        className={cx('am-tile', tinted && 'am-tile-tinted', flashing && 'am-flash')}
        data-state={state}
        data-between={betweenRuns || undefined}
        style={
          {
            '--am-tile-color': `var(--mantine-color-${color}-filled)`,
            '--am-tile-tint': `var(--mantine-color-${tint}-light)`,
            '--am-tile-text': `var(--mantine-color-${color}-text)`,
          } as CSSProperties
        }
      >
        <div className="am-tile-head">
          <div className="am-tile-name" title={group.name}>
            {group.name}
          </div>
          <div className="am-tile-meta">
            <span className="am-tile-pill">
              <span className="am-tile-dot" aria-hidden="true" />
              {betweenRuns ? 'Between runs' : STATE_LABEL[state]}
              {span && <span className="am-tile-span"> · {span}</span>}
            </span>
            {model && (
              <span className="am-tile-model" title={model}>
                {modelLabel(model)}
              </span>
            )}
          </div>
        </div>

        {(prompts.length > 0 || questions.length > 0) && (
          <div className="am-tile-asks">
            {prompts.length > 0 && asking && (
              <Jumper
                jump={{ to: agentPath(asking.id), flash: ['permission-prompts'] }}
                label={`${prompts[0]!.summary || prompts[0]!.tool}: answer it on the agent's page`}
                className="am-tile-ask"
              >
                <IconHandStop size="1em" aria-hidden="true" />
                <span className="am-tile-ask-text">
                  {prompts[0]!.questions?.length ? 'Asks you' : 'Asks to run'}: {prompts[0]!.summary || prompts[0]!.tool}
                </span>
              </Jumper>
            )}
            {questions.length > 0 && (
              <Jumper jump={questionsJump(questions)} label={`${plural(questions.length, 'question')} for you: answer on the Feedback tab`} className="am-tile-ask am-tile-ask-q">
                <IconMessageQuestion size="1em" aria-hidden="true" />
                <span className="am-tile-ask-text">{plural(questions.length, 'question')} for you</span>
              </Jumper>
            )}
          </div>
        )}

        <div className="am-tile-body">
          {unfinished && <div className="am-tile-unfinished am-tile-clamp">Unfinished: {unfinished}</div>}
          {lead.story && <div className="am-tile-story am-tile-clamp">{lead.story}</div>}
          {doing && (
            <div className={cx('am-tile-task am-tile-clamp', !lead.task && 'am-tile-dim', lead.story && 'am-tile-opt')}>
              {state === 'working' && <span className="am-tile-caret" aria-hidden="true">▸ </span>}
              {doing}
            </div>
          )}
          {result && (
            <div className="am-tile-result am-tile-clamp" title={result.title}>
              ✓ {result.title}
            </div>
          )}
          {prompt && (
            <div className={cx('am-tile-prompt am-tile-clamp', (lead.story || doing) && 'am-tile-opt')}>
              {prompt === lead.prompt ? 'You: ' : ''}
              {prompt}
            </div>
          )}
          {nothingYet && <div className="am-tile-dim">Nothing reported yet</div>}
        </div>

        {loops.length > 0 && (
          <div className="am-tile-loops">
            {loops.slice(0, 2).map((l) => (
              <LoopLine key={l.id} loop={l} />
            ))}
            {loops.length > 2 && (
              <div className="am-tile-loop-more">
                <Jumper jump={loopsJump(loops.slice(2))} label={`${plural(loops.length - 2, 'more loop')}: see them on the Loops tab`} className="am-tile-dim">
                  +{plural(loops.length - 2, 'more loop')}
                </Jumper>
              </div>
            )}
          </div>
        )}

        <div className="am-tile-foot">
          <FootExtra>{lead.machine}</FootExtra>
          {group.instances.length > 1 && <FootExtra>{plural(group.instances.length, 'session')}</FootExtra>}
          {threads > 0 && <FootExtra>{plural(threads, 'sub-agent')}</FootExtra>}
          {tokens > 0 && <FootExtra>{formatCount(tokens)} tokens</FootExtra>}
          <RelativeTime iso={lastActive} size="xs" c="dimmed" />
        </div>
      </Link>
      {onHide && (
        // Beside the link, not in it: a button inside a link isn't allowed.
        <Tooltip label="Hide. Settings can show it again." withArrow>
          <ActionIcon className="am-tile-hide" variant="subtle" color="gray" size="sm" aria-label={`Hide ${group.name}`} onClick={onHide}>
            <IconEyeOff size={16} />
          </ActionIcon>
        </Tooltip>
      )}
    </div>
  );
}
