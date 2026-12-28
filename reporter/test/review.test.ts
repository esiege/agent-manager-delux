import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { checkRefs, digestRuns, digestText, extractJson, findClaude, reviewerEnv, reviewLockProjects, reviewTaskProjects, reviewTestProjects, runLockReview, runTaskReview, runTestReview, runTokenReview, reviewTokenProjects, streamReader, streamSettingsFile } from '../src/review';
import { registryValue } from '../src/userVariable';

const at = (minute: number, second = 0) => `2026-12-02T10:${String(minute).padStart(2, '0')}:${String(second).padStart(2, '0')}.000Z`;
const use = (minute: number, second: number, id: string, name: string, input: Record<string, unknown>, usage = { input_tokens: 10, output_tokens: 500, cache_read_input_tokens: 90_000, cache_creation_input_tokens: 0 }) =>
  JSON.stringify({ type: 'assistant', timestamp: at(minute, second), message: { id: `m-${id}`, usage, content: [{ type: 'tool_use', id, name, input }] } });
const result = (minute: number, second: number, id: string, failed = false) =>
  JSON.stringify({ type: 'user', timestamp: at(minute, second), message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: failed }] } });

describe('review', () => {
  it("digests a session's runs from its transcript: tools, the slow calls, what repeats", () => {
    const cwd = 'C:\\repos\\game';
    const windows = [2, 1, 0].map((i) => ({ startedAt: at(i * 10), endedAt: at(i * 10 + 5), idle: false, note: `run ${i}` }));
    const lines: string[] = [];
    for (const i of [0, 1, 2]) {
      const m = i * 10;
      lines.push(use(m, 1, `r${i}`, 'Read', { file_path: 'C:\\repos\\game\\docs\\loop.md' }), result(m, 2, `r${i}`));
      lines.push(use(m, 3, `b${i}`, 'Bash', { command: 'npm run build' }), result(m + 2, 3, `b${i}`, i === 1));
    }
    // A sub-agent's lines, and one from before the runs, don't count.
    lines.push(JSON.stringify({ type: 'assistant', isSidechain: true, timestamp: at(1), message: { content: [{ type: 'tool_use', id: 'x', name: 'Bash', input: { command: 'side' } }] } }));
    const runs = digestRuns(lines.join('\n'), windows, cwd, Date.parse(at(59)));
    expect(runs.map((r) => r.calls.length)).toEqual([2, 2, 2]);
    expect(runs[0]!.calls[1]).toMatchObject({ tool: 'Bash', what: 'npm run build', seconds: 120, failed: false });
    expect(runs[0]!.output).toBe(1000);
    const text = digestText(runs);
    expect(text).toContain('2 tool calls, 1 failed');
    expect(text).toContain('2m  Bash: npm run build');
    expect(text).toContain('docs/loop.md: in 3 runs, 3 times');
    expect(text).toContain('npm run build: in 3 runs, 3 times, 2m each');
    expect(text).toContain('context 90k at its end');
    expect(text).not.toContain('side');
    expect(digestText(digestRuns('', windows, cwd))).toContain('Nothing of these runs');
  });

  it('finds the JSON in a reply with words or a fence around it', () => {
    expect(extractJson('{"summary":"a"}')).toEqual({ summary: 'a' });
    expect(extractJson('Here it is:\n```json\n{"summary":"b"}\n```\nDone.')).toEqual({ summary: 'b' });
    expect(extractJson('Sure. {"summary":"c","issues":[{"text":"}"}]} Thanks')).toEqual({ summary: 'c', issues: [{ text: '}' }] });
    expect(extractJson('No JSON here')).toBeNull();
    expect(extractJson('[1,2]')).toBeNull();
  });

  it('leaves out references that are not files in the project', () => {
    const dir = mkdtempSync(join(tmpdir(), 'am-review-'));
    mkdirSync(join(dir, 'tools'));
    writeFileSync(join(dir, 'tools', 'build.ps1'), '');
    const answer = {
      issues: [{ text: 'x', refs: ['tools/build.ps1:12-30', 'tools/gone.ps1:1', 'tools/build.ps1'] }],
      suggestions: [{ text: 'y', refs: ['nope.ts:3'] }, { text: 'z' }],
    };
    expect(checkRefs(answer, dir)).toBe(2);
    expect(answer.issues[0]!.refs).toEqual(['tools/build.ps1:12-30', 'tools/build.ps1']);
    expect(answer.suggestions[0]!.refs).toEqual([]);
  });

  it('finds Claude Code on the PATH, or in the newest VS Code extension', () => {
    const name = process.platform === 'win32' ? 'claude.exe' : 'claude';
    const home = mkdtempSync(join(tmpdir(), 'am-home-'));
    expect(findClaude({ PATH: '' }, home)).toBeNull();
    for (const v of ['2.1.99', '2.1.334', '2.1.4']) {
      const dir = join(home, '.vscode', 'extensions', `anthropic.claude-code-${v}-win32-x64`, 'resources', 'native-binary');
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, name), '');
    }
    expect(findClaude({ PATH: '' }, home)).toContain('2.1.334');
    const bin = join(home, 'bin');
    mkdirSync(bin);
    writeFileSync(join(bin, name), '');
    expect(findClaude({ PATH: bin }, home)).toBe(join(bin, name));
  });
});

describe("a review of a project's tasks", () => {
  afterEach(() => vi.unstubAllGlobals());
  const config = { url: 'https://manager.test', key: 'k', machine: 'pc', messages: true };

  /** The manager, as fetch sees it: answers the job, keeps what is posted. */
  function manager(answers: number[] = [], apiKey: { id: string; name: string } | null = null, plans?: { id: string; name: string }[]) {
    const posted: { path: string; body: Record<string, unknown> }[] = [];
    vi.stubGlobal('fetch', async (url: string, init?: { method?: string; body?: string }) => {
      const path = url.replace('https://manager.test/api/v1', '');
      if (!init?.method || init.method === 'GET') {
        return new Response(JSON.stringify({ review: { answer: null, failed: null }, prompt: 'Review the tasks.', apiKey, plans }), { status: 200 });
      }
      posted.push({ path, body: JSON.parse(init.body ?? '{}') as Record<string, unknown> });
      const status = answers.shift() ?? 200;
      return new Response(JSON.stringify(status === 200 ? { ok: true } : { error: 'answer.summary is required and must be text' }), { status });
    });
    return posted;
  }

  it('runs the reviewer on the job, sends its answer, and has it try once more when the answer is refused', async () => {
    const posted = manager([400]);
    const asked: string[] = [];
    const replies = ['{"working": []}', '```json\n{"summary": "Fine."}\n```'];
    await runTaskReview(config, 'Twisted Vanworld', 'ab12cd34', tmpdir(), async (prompt) => {
      asked.push(prompt);
      return { text: replies.shift()!, sessionId: 's1', usd: 0.1, failed: null };
    });
    expect(asked[0]).toMatch(/^Review the tasks\./);
    expect(asked[0]).toContain('Your whole reply is the JSON object');
    expect(asked[1]).toMatch(/^The answer was refused/);
    expect(posted.map((p) => p.path)).toEqual(['/tasks/review-answer', '/tasks/review-answer']);
    expect(posted[1]!.body).toMatchObject({ project: 'Twisted Vanworld', review: 'ab12cd34', answer: { summary: 'Fine.' }, cost: { usd: 0.2 } });
  });

  it('runs the reviewer on the API key the job names, and none without that key on the PC', async () => {
    const posted = manager([], { id: 'api-credits', name: 'API credits' });
    const keys: unknown[] = [];
    const read: string[] = [];
    const readKey = (name: string) => (read.push(name), 'sk-ant-test');
    await runTaskReview(config, 'Twisted Vanworld', 'ab12cd34', tmpdir(), async (_prompt, _cwd, _resume, _timeout, apiKey) => {
      keys.push(apiKey);
      return { text: '{"summary": "Fine."}', sessionId: 's1', usd: 0.1, failed: null };
    }, readKey);
    expect(read).toEqual(['CLAUDE_SUB_API_CREDITS']);
    expect(keys).toEqual([{ apiKey: 'sk-ant-test' }]);
    expect(posted[0]!.body).toMatchObject({ answer: { summary: 'Fine.' } });

    posted.length = 0;
    keys.length = 0;
    await runTaskReview(config, 'Twisted Vanworld', 'ab12cd34', tmpdir(), async (_p, _c, _r, _t, apiKey) => (keys.push(apiKey), { text: '{}', sessionId: null, usd: null, failed: null }), () => null);
    expect(keys).toEqual([]);
    expect(posted[0]!.body.failed).toMatch(/^No API key for API credits on this PC: save it as the user variable CLAUDE_SUB_API_CREDITS/);
  });

  it('moves to the next plan when one is at its limit, and stays there for the retry', async () => {
    const plans = [{ id: 'main', name: 'Main account' }, { id: 'gone', name: 'No token here' }, { id: 'jls', name: 'JLS' }];
    const full = { text: '', sessionId: null, usd: null, failed: "Claude Code ended with code 1: You've hit your weekly limit · resets Dec 27, 11am" };
    const readKey = (name: string) => (name === 'CLAUDE_SUB_JLS' ? 'token' : null);
    let posted = manager([400], null, plans);
    let on: unknown[] = [];
    await runTaskReview(config, 'Twisted Vanworld', 'ab12cd34', tmpdir(), async (_p, _c, _r, _t, o) => (on.push(o), o?.token ? { text: '{"summary": "Fine."}', sessionId: 's1', usd: null, failed: null } : full), readKey);
    expect(on).toEqual([{}, { token: 'token' }, { token: 'token' }]);
    expect(posted.at(-1)!.body).toMatchObject({ answer: { summary: 'Fine.' } });

    // Every plan full: it says which were tried.
    posted = manager([], null, plans);
    await runTaskReview(config, 'Twisted Vanworld', 'ab12cd34', tmpdir(), async () => full, readKey);
    expect(posted[0]!.body.failed).toMatch(/^JLS: .*weekly limit.*\(tried Main account, then JLS\)$/);

    // Any other failure is the review's own: no second plan is spent on it.
    posted = manager([], null, plans);
    on = [];
    await runTaskReview(config, 'Twisted Vanworld', 'ab12cd34', tmpdir(), async (_p, _c, _r, _t, o) => (on.push(o), { ...full, failed: 'The reviewer took longer than 20 minutes and was stopped' }), readKey);
    expect(on).toHaveLength(1);
  });

  it("puts a plan's token in the reviewer's environment, over anything that outranks it", () => {
    expect(reviewerEnv({ PATH: 'p', CLAUDE_CODE_OAUTH_TOKEN: 'old', ANTHROPIC_AUTH_TOKEN: 'b', ANTHROPIC_API_KEY: 'k' }, { token: 'new' })).toEqual({ PATH: 'p', CLAUDE_CODE_OAUTH_TOKEN: 'new', AGENT_MANAGER_QUIET: '1' });
  });

  it('puts the key in the reviewer\'s environment, over a bearer token, and reads it from the registry', () => {
    const base = { PATH: 'p', CLAUDECODE: '1', CLAUDE_CODE_OAUTH_TOKEN: 'oauth', ANTHROPIC_AUTH_TOKEN: 'bearer' };
    expect(reviewerEnv(base)).toEqual({ PATH: 'p', ANTHROPIC_AUTH_TOKEN: 'bearer', AGENT_MANAGER_QUIET: '1' });
    expect(reviewerEnv(base, { apiKey: 'sk-ant-test' })).toEqual({ PATH: 'p', ANTHROPIC_API_KEY: 'sk-ant-test', AGENT_MANAGER_QUIET: '1' });
    const out = '\r\nHKEY_CURRENT_USER\\Environment\r\n    CLAUDE_SUB_API_CREDITS    REG_SZ    sk-ant-test\r\n\r\n';
    expect(registryValue(out, 'CLAUDE_SUB_API_CREDITS')).toBe('sk-ant-test');
    expect(registryValue(out, 'CLAUDE_SUB_OTHER')).toBeNull();
  });

  it("says why when the reviewer can't run, and starts none for a project this PC has no session of", async () => {
    const posted = manager();
    await runTaskReview(config, 'Twisted Vanworld', 'ab12cd34', tmpdir(), async () => ({ text: '', sessionId: null, usd: null, failed: 'Claude Code was not found' }));
    expect(posted).toEqual([{ path: '/tasks/review-answer', body: { project: 'Twisted Vanworld', review: 'ab12cd34', failed: 'Claude Code was not found' } }]);

    posted.length = 0;
    const started: string[][] = [];
    await reviewTaskProjects(config, [{ project: 'No Such Project 7f3a', review: 'ab12cd34', agentId: 'pc/claude/none' }], async (args) => void started.push(args));
    expect(started).toEqual([]);
    expect(posted[0]).toMatchObject({ path: '/tasks/review-launch', body: { status: 'failed', machine: 'pc' } });
    await reviewTaskProjects({ ...config, messages: false }, [{ project: 'X', review: 'ab12cd34', agentId: 'a' }], async (args) => void started.push(args));
    expect(posted[1]!.body.reason).toMatch(/Messages are off/);
  });
});

describe("a review of a project's locks", () => {
  afterEach(() => vi.unstubAllGlobals());
  const config = { url: 'https://manager.test', key: 'k', machine: 'pc', messages: true };

  it('runs the reviewer on the lock job and sends its answer there, and acks its start on the lock path', async () => {
    const posted: { path: string; body: Record<string, unknown> }[] = [];
    const got: string[] = [];
    vi.stubGlobal('fetch', async (url: string, init?: { method?: string; body?: string }) => {
      const path = url.replace('https://manager.test/api/v1', '');
      if (!init?.method || init.method === 'GET') {
        got.push(path);
        return new Response(JSON.stringify({ review: { answer: null, failed: null }, prompt: 'Review the locks.', apiKey: null }), { status: 200 });
      }
      posted.push({ path, body: JSON.parse(init.body ?? '{}') as Record<string, unknown> });
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });
    const asked: string[] = [];
    await runLockReview(config, 'Twisted Vanworld', 'ab12cd34', tmpdir(), async (prompt) => {
      asked.push(prompt);
      return { text: '{"summary": "One lock."}', sessionId: 's1', usd: 0.1, failed: null };
    });
    expect(got).toEqual(['/locks/review-job?project=Twisted%20Vanworld&review=ab12cd34&machine=pc']);
    expect(asked[0]).toMatch(/^Review the locks\./);
    expect(posted).toEqual([expect.objectContaining({ path: '/locks/review-answer', body: expect.objectContaining({ project: 'Twisted Vanworld', review: 'ab12cd34', answer: { summary: 'One lock.' } }) })]);

    posted.length = 0;
    const started: string[][] = [];
    await reviewLockProjects(config, [{ project: 'No Such Project 7f3a', review: 'ab12cd34', agentId: 'pc/claude/none' }], async (args) => void started.push(args));
    expect(started).toEqual([]);
    expect(posted[0]).toMatchObject({ path: '/locks/review-launch', body: { status: 'failed', machine: 'pc' } });
  });
});

describe("a review of a project's tests", () => {
  afterEach(() => vi.unstubAllGlobals());
  const config = { url: 'https://manager.test', key: 'k', machine: 'pc', messages: true };

  it('runs the reviewer on the test job and sends its answer there, and acks its start on the test path', async () => {
    const posted: { path: string; body: Record<string, unknown> }[] = [];
    const got: string[] = [];
    vi.stubGlobal('fetch', async (url: string, init?: { method?: string; body?: string }) => {
      const path = url.replace('https://manager.test/api/v1', '');
      if (!init?.method || init.method === 'GET') {
        got.push(path);
        return new Response(JSON.stringify({ review: { answer: null, failed: null }, prompt: 'Review the tests.', apiKey: null }), { status: 200 });
      }
      posted.push({ path, body: JSON.parse(init.body ?? '{}') as Record<string, unknown> });
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });
    await runTestReview(config, 'Twisted Vanworld', 'ab12cd34', tmpdir(), async () => ({ text: '{"summary": "Steady tests."}', sessionId: 's1', usd: null, failed: null }));
    expect(got).toEqual(['/tests/review-job?project=Twisted%20Vanworld&review=ab12cd34&machine=pc']);
    expect(posted).toEqual([expect.objectContaining({ path: '/tests/review-answer', body: expect.objectContaining({ project: 'Twisted Vanworld', review: 'ab12cd34', answer: { summary: 'Steady tests.' } }) })]);

    posted.length = 0;
    const started: string[][] = [];
    await reviewTestProjects(config, [{ project: 'No Such Project 7f3a', review: 'ab12cd34', agentId: 'pc/claude/none' }], async (args) => void started.push(args));
    expect(started).toEqual([]);
    expect(posted[0]).toMatchObject({ path: '/tests/review-launch', body: { status: 'failed', machine: 'pc' } });

    // A review of where its tokens go runs the same way, on its own routes.
    posted.length = 0;
    got.length = 0;
    await runTokenReview(config, 'No Such Project 7f3a', 'ab12cd34', tmpdir(), async () => ({ text: '{"summary": "Mostly rebuilds."}', sessionId: 's1', usd: null, failed: null }));
    expect(got).toEqual(['/tokens/review-job?project=No%20Such%20Project%207f3a&review=ab12cd34&machine=pc']);
    expect(posted[0]).toMatchObject({ path: '/tokens/review-answer', body: { answer: { summary: 'Mostly rebuilds.' } } });
    posted.length = 0;
    await reviewTokenProjects(config, [{ project: 'No Such Project 7f3a', review: 'ab12cd34', agentId: 'pc/claude/none' }], async (args) => void started.push(args));
    expect(posted[0]).toMatchObject({ path: '/tokens/review-launch', body: { status: 'failed', machine: 'pc' } });
  });
});

describe('streamReader', () => {
  it('hears the message under way, starts over at a new one, and keeps the result line', () => {
    const heard: string[] = [];
    const r = streamReader((t) => heard.push(t));
    const ev = (event: unknown) => JSON.stringify({ type: 'stream_event', event }) + '\n';
    const delta = (text: string) => ev({ type: 'content_block_delta', delta: { type: 'text_delta', text } });
    const all = ev({ type: 'message_start' }) + delta('Let me look') + ev({ type: 'message_start' }) + delta('It is ') + delta('done ✓') + JSON.stringify({ type: 'result', result: 'It is done ✓', session_id: 'abcd1234' });
    // Cut anywhere: a line split between chunks still reads whole.
    for (let i = 0; i < all.length; i += 7) r.add(all.slice(i, i + 7));
    expect(heard).toEqual(['Let me look', 'It is ', 'It is done ✓']);
    expect(r.result()).toMatchObject({ result: 'It is done ✓', session_id: 'abcd1234' });
  });

  it('says what the session is doing while it calls tools', () => {
    const doing: (string | null)[] = [];
    const r = streamReader((_t, d) => doing.push(d));
    const tool = (name: string, input: object) => JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name, input }] } }) + '\n';
    r.add(JSON.stringify({ type: 'stream_event', event: { type: 'content_block_start', content_block: { type: 'thinking' } } }) + '\n');
    r.add(tool('Read', { file_path: 'C:\\repo\\web\\src\\pages\\ChatPage.tsx' }) + tool('Grep', { pattern: 'chatPartial' }));
    r.add(JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Done' } } }) + '\n');
    expect(doing).toEqual(['Thinking', 'Reading ChatPage.tsx', 'Searching for "chatPartial"', null]);
  });
});

describe('streamReader steps', () => {
  it('keeps what it thought, each tool call with what it found, and what it wrote between', () => {
    let last: import('@agent-manager-delux/shared').ChatStep[] = [];
    const r = streamReader((_t, _d, steps) => (last = steps.map((s) => ({ ...s }))));
    const ev = (event: unknown) => JSON.stringify({ type: 'stream_event', event }) + '\n';
    r.add(ev({ type: 'message_start' }) + ev({ type: 'content_block_start', content_block: { type: 'thinking' } }));
    r.add(ev({ type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'Look at the ' } }) + ev({ type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'chat page.' } }));
    r.add(ev({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'Let me look.' } }));
    r.add(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'tu1', name: 'Grep', input: { pattern: 'ChatPage' } }] } }) + '\n');
    r.add(JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'tu1', content: 'Found 2 files' }] } }) + '\n');
    r.add(ev({ type: 'message_start' }) + ev({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'It is ChatPage.tsx.' } }));
    expect(last).toEqual([
      { n: 0, kind: 'thinking', title: 'Thinking', detail: 'Look at the chat page.' },
      { n: 1, kind: 'tool', title: 'Searching for "ChatPage"', detail: 'pattern: ChatPage', result: 'Found 2 files' },
      { n: 2, kind: 'note', title: 'Wrote', detail: 'Let me look.' },
    ]);
  });
});

describe('streamSettingsFile', () => {
  it('writes the streamed run settings to a file (JSON text loses its quotes through a claude.cmd)', () => {
    const was = process.env.AGENT_MANAGER_HOME;
    process.env.AGENT_MANAGER_HOME = join(mkdtempSync(join(tmpdir(), 'am-settings-')), 'home');
    try {
      const file = streamSettingsFile();
      expect(file.endsWith('chat-settings.json')).toBe(true);
      expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ showThinkingSummaries: true });
      expect(streamSettingsFile()).toBe(file);
    } finally {
      if (was === undefined) delete process.env.AGENT_MANAGER_HOME;
      else process.env.AGENT_MANAGER_HOME = was;
    }
  });
});
