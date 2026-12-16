import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach } from 'vitest';

// agentctl writes its log, config and Claude Code settings under the user's home. A test that sets
// none of its own would write into this PC's real ones, so every test starts with throwaway ones.
const home = mkdtempSync(join(tmpdir(), 'agentctl-test-home-'));

beforeEach(() => {
  process.env.AGENT_MANAGER_HOME ??= home;
  process.env.CLAUDE_SETTINGS_PATH ??= join(home, 'claude-settings.json');
  process.env.CLAUDE_STATE_PATH ??= join(home, 'claude-state.json');
});
