// Bundles agentctl into one file and copies it to the web app, which serves it at /agentctl.js.
import { copyFileSync, mkdirSync, readFileSync } from 'node:fs';
import { build } from 'esbuild';

// The update log at the top of the instructions goes into agentctl, so the note after a self-update
// can show what changed without fetching anything.
const instructions = readFileSync('../web/public/instructions.md', 'utf8');
const from = instructions.indexOf("## What's new");
const to = instructions.indexOf('<!-- end of update log -->');
if (from < 0 || to < from) throw new Error('No update log ("## What\'s new" … "<!-- end of update log -->") in web/public/instructions.md');

await build({
  define: { __UPDATE_LOG__: JSON.stringify(instructions.slice(from, to)) },
  entryPoints: ['src/agentctl.ts'],
  outfile: 'dist/agentctl.js',
  bundle: true,
  platform: 'node',
  target: 'node18',
  format: 'cjs',
  banner: { js: '#!/usr/bin/env node' },
  logLevel: 'info',
});

mkdirSync('../web/public', { recursive: true });
copyFileSync('dist/agentctl.js', '../web/public/agentctl.js');
