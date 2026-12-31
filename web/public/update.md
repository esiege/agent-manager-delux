# Agent Manager Delux: update to the latest

Updated: **2026-12-31** · Instructions version: **56**

You are an AI agent on a PC that already reports to Agent Manager Delux, and the person wants this PC on the latest version. This page tells you how. It takes a minute and changes nothing else on the PC. (Setting up a new PC? Use `$MANAGER_URL/instructions.md` instead.)

## If this was sent to you: check for an update first

Run:

```bash
node "$HOME/.agent-manager/agentctl.js" version
```

- It prints `agentctl, instructions version 56 (2026-12-31)` or a later version or date: this PC is up to date. Only check step 5 below (the `CLAUDE.md` section), then tell the person "Already up to date" and stop.
- It prints an older version, a version without a date, or nothing (the file is missing): follow the steps below. If the file is missing, this PC was never set up: follow `$MANAGER_URL/instructions.md` instead.

- **`$MANAGER_URL`** below means the address you fetched this page from, without `/update.md` (for example `https://agents.example.net`).
- If a tool gave you a summary of this page, fetch the raw file (`curl -fsSL $MANAGER_URL/update.md`) so you have the exact commands.
- **The machine key is a secret.** It is never on this page and the update doesn't need it on the command line: `install` reuses the saved one. Don't print it, log it or write it anywhere.

## What's new

Note the version `agentctl version` printed before you update. Once updated, see only what changed since then, and do what applies to this project:

```bash
node "$HOME/.agent-manager/agentctl.js" changes --since <the version it printed>
```

Don't read all of `$MANAGER_URL/instructions.md` for this: `changes` prints just the new entries of its update log ("What's new" at its top). After a self-update ("Update all PCs" or Auto-update), agentctl prints them in each session once by itself.

## Claude Code

1. Check this PC is set up: `node "$HOME/.agent-manager/agentctl.js" doctor` should show a config and `Hooks: installed`. If the file isn't there, stop and follow `$MANAGER_URL/instructions.md` instead.
2. Download the latest agentctl over the old one.

   PowerShell:
   ```powershell
   Invoke-WebRequest "$MANAGER_URL/agentctl.js" -OutFile "$HOME\.agent-manager\agentctl.js" -UseBasicParsing
   ```
   bash or zsh:
   ```bash
   curl -fsSL "$MANAGER_URL/agentctl.js" -o "$HOME/.agent-manager/agentctl.js"
   ```
3. Install it again. This keeps the saved URL, key and machine name, refreshes the hooks in `~/.claude/settings.json` (after backing it up), turns on messages from Agent Manager Delux, and restarts the heartbeat on the new version. (If the person turned messages off on purpose, leave out `--allow-messages`.)
   ```bash
   node "$HOME/.agent-manager/agentctl.js" install --allow-messages
   ```
4. Check:
   - `node "$HOME/.agent-manager/agentctl.js" version` says `instructions version 56`.
   - `node "$HOME/.agent-manager/agentctl.js" doctor` shows `Updates: on`.
   - `node "$HOME/.agent-manager/agentctl.js" doctor` shows `Hooks: installed`, `Messages: on` and `Connection: OK`.
5. Update the `## Agent Manager Delux` section (older installs call it `## Agent Manager`) of the user's `~/.claude/CLAUDE.md` (and of the project's `CLAUDE.md`, if it has one) to the text below. Replace the old section rather than adding a second one; add it if there is none. Leave the rest of the file alone.

   ```markdown
   ## Agent Manager Delux
   - When you start on a story or ticket, run
     `node "$HOME/.agent-manager/agentctl.js" story "<KEY-123: the story's title, or one line on the goal>" --type <kind of work>`,
     where the kind of work is one of: feature, bugfix, testing, refactor, infra, docs, level-design,
     game-design, writing, art, community, planning, other. Run it again with the new type when the work changes kind.
   - When you finish a request that changed files, commit it (one commit, with a clear subject: it
     becomes the report's name; one task is one commit where it can be, its subject starting with the
     task's key, such as `T-12: ...`). The report is made from that commit and your final message
     when the request ends, so end the message with 2 to 5 short bullets on what you did, then a
     "How to check" list: few, concrete checks, where to look and what the person will see there.
   - To ask the person for feedback (a design pick, "does this look right?", a sound check), ask on
     the Feedback tab: one item per request, named in the title. Don't wait on it: build your default
     first and say what it is.
     `node "$HOME/.agent-manager/agentctl.js" feedback ask "<the item>" --body "<what's built; the default you go with>" --image <shot> --choice "<question>|<the option you recommend>*|<other option>"`
     (the `*` marks the one option you recommend).
     When an answer arrives (posted into the session, or listed by `agentctl feedback list`), read it
     with `node "$HOME/.agent-manager/agentctl.js" feedback <id>`, then keep its status current as you
     work: `feedback status <id> planning`, then `implementing`, then
     `closed --note "<what you did, in their words>"`. If you have more questions, ask them with
     `feedback ask ... --follows <id>` instead.
   - Before you ship a release, run `node "$HOME/.agent-manager/agentctl.js" release plan` and follow it:
     the version to give it and whether one is due (the person sets the cadence and versioning on the
     Releases tab; never raise the first number). When you ship one (a tag, a build, a store update),
     announce it on the Releases tab with its link, change notes and what the person should know about it:
     `node "$HOME/.agent-manager/agentctl.js" release "<version>" --url <where it is> --notes "<Markdown change notes>" --comment "<what to try first; what's rough>"`
   - When you run a loop (work you repeat on a schedule, such as with /loop), start every run with
     `node "$HOME/.agent-manager/agentctl.js" loop run "<the loop's name>" --every <5m|30m|1h|1d>`
     and do what it prints: the loop's instructions (the person edits them on the Loops tab, so
     follow these, not an older copy), their comments, the cadence to schedule by, or that it's paused.
     Name a status right away and each time the run changes what it's doing (required):
     `loop status "<Build|Tests|Locked|...>"`, short categories you reuse, "Locked" while you wait for
     something another loop has.
     End every run's final message with a line of its own: `Run: <one line: what this run did>`, or
     `Idle: <why>` if there was nothing to do. That line ends the run.
     A loop never waits on the person: when a run needs their decision or go, ask on the Feedback
     tab and go with your default. If the task can't go on without the answer, ask with
     `--task <key>` (it waits as Blocked until they answer) and take the next task: there's always
     something to work on, so waiting on an answer is no reason to idle.
   - The person and agents plan shutdowns, PC reservations and cleanups. When a
     message or `loop run` tells you of one, do what it says. If you need a PC to yourself (a test
     nothing may disturb), reserve it first: `agentctl event reserve "<what for>" --minutes <n>`. When
     the person tells you they want to shut down or upgrade a PC, add it: `agentctl event add shutdown
     "<title>"`, and `agentctl event <id> --wait 600` says when it's OK.
   - An agentctl call in a command of its own costs a whole extra request that reads your context
     again. Put each one in the same command as the work next to it, joined with `;`
     (`node "$HOME/.agent-manager/agentctl.js" loop status Build; npm run build`).
   - Save every picture you make (screenshots, renders, mockups, contact sheets) as PNG, not JPEG, and set
     scripts that make them to PNG. Use another type only when the person asks or what reads it needs it.
   - Say how much work things are, in effort points (1 tiny, 2 small, 3 medium, 5 large, 8 very large, 13 huge,
     21 massive). When the person asks for something, or you add a task, tell them its effort; at 8 or more, also
     about how many hours, and a cheaper way with its effort. When a change makes a task bigger, say so first:
     "This takes T-12 from a 3 to a 21: about 100 more hours of work, because ...", and set its new effort.
   - Keep everything short and plain. Never include secrets, file contents or command lines.
   ```
6. Tell the person it's done. Sessions that are already open pick up the new version at their next step; there's nothing to restart. On the Agents tab, this PC's sessions lose their "old version" badge once they report again.

### If you can't finish the update yourself

Claude Code in auto mode won't let an agent change Claude Code's own settings, so step 3 may be blocked. That's expected: don't try to work around it. Do step 2 if you're allowed to, then give the person these commands to run in their own PowerShell window (a VS Code terminal works), filled in and as one code block:

```powershell
Invoke-WebRequest "<$MANAGER_URL>/agentctl.js" -OutFile "$HOME\.agent-manager\agentctl.js" -UseBasicParsing
node "$HOME\.agent-manager\agentctl.js" install --allow-messages
node "$HOME\.agent-manager\agentctl.js" doctor
```

Then do step 5 yourself if you can, or show the person the new section to paste.

## Any other agent or service

Nothing to install. Version 39: `POST /api/v1/feedback` takes an optional `task` (a task's key, and `taskProject` for another project's): that task waits as Blocked until the person answers, so take the next task meanwhile. Version 38 adds the Assets tab: `GET /api/v1/assets` lists the game's shared files (with your key), `GET /api/v1/assets/file?id=<id>` fetches one (it may answer a part at a time: ask with `Range` for the rest), and `POST /api/v1/assets` with `{"fileName", "contentType", "bytes", "category", "project"}`, then each 8 MB part to `POST /api/v1/assets/part?id=<id>&part=<n>` in order, then `POST /api/v1/assets/done` with `{"id"}` adds one. Version 37: `POST /api/v1/loops/run` puts the loop's queue in `queue` (and a `QUEUE:` warning): work those tasks first, and pass them on to any script or helper that picks the work; send `"storySet": true` with a report when you name a story, so the run is credited with its task. Version 36 adds events: `GET /api/v1/calendar` lists shutdowns, reservations, cleanups and announcements, `POST /api/v1/calendar` adds one (`{"agentId", "kind", "title", "machine", "startsAt", "durationMinutes"}`), `POST /api/v1/calendar/reply` says `{"id", "agentId", "state": "ready"|"busy", "note"}`, and `POST /api/v1/calendar/end` ends your own. A loop run's `warnings` list what's on for its PC. Version 29: a request you file as a task made before it shows as "Task already exists", so file a note that asks for what a task already covers as that task. Version 28 adds `"status": "filed"` with `"task": "<key>"` to `POST /api/v1/feedback/status`, for a request you filed as a task (a task whose description cites the request's id links by itself). Version 27 changes one loop rule: a loop never waits on the person's answer (it goes with its default, or takes the next task), and `POST /api/v1/loops/run` lists its unanswered questions in `warnings`. Version 26 adds an optional `loopEnd` (`{"note", "idle"}`) to a report that ends a loop's request (with `loop` and `"turn": "end"`): it ends the run as `POST /api/v1/loops/end` would, in the same call. Version 14 adds an optional `product` to releases (the game's guide or site, with `project` staying the game) and `POST /api/v1/releases/move`. Version 13 changes two loop rules: send a loop's existing instructions as they are, and while a loop is `paused` run it every 30 minutes. Version 12 adds an optional `type` (`game`, `website`, `artifact`) to releases. Version 11 adds nothing for you (approvals are for Claude Code sessions). Version 10 adds `POST /api/v1/loops/status`. Version 9 adds loops: see "Loops" under "Any other agent or service" in `$MANAGER_URL/instructions.md`. Version 8 adds `releasedAt` and screenshots (`POST /api/v1/releases/screenshot`) to releases, and lets a resend correct only the fields it gives. Version 7 adds releases: see "Releases" under "Any other agent or service" in `$MANAGER_URL/instructions.md`. Version 6 only changes agentctl. Version 5 adds captions, groups, replacements and "n/a" ratings to feedback requests, and `POST /api/v1/feedback/ready`. Version 4 adds feedback requests: see "Feedback" under "Any other agent or service" in `$MANAGER_URL/instructions.md`. Version 3 adds two optional report fields: `workType` (the kind of work you're doing) and `usage` (the tokens you used, if you know them). Version 2 added `story`, `task`, `prompt`, `turn` (`start` and `end` of a request) and `result` (the report of finished work). See "Report" in `$MANAGER_URL/instructions.md` for what each one means, start sending the ones that fit, and send `"instructionsVersion": 14` with your reports.
