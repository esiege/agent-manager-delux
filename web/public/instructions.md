# Agent Manager Delux: how to report in

Instructions version: **60** · Updated: **2027-01-01**

Already set up on this PC? Follow `$MANAGER_URL/update.md` instead: it checks whether you're on the latest and updates if not.

## What's new

The update log, newest first. After an update, read from the top down to the version you had, and do what applies to this project. agentctl prints the new entries once in each session after it updates itself ("Update all PCs" or Auto-update on the Instructions tab).

### Version 60 · 2027-01-01

- **The person can rename a project in Settings**, under Project names, or make two names one. Everything kept under the old name goes to the new one, and this PC then reports under the new name by itself. **Don't rename the project's folder for it.** `--game` with the old name still works. If the person merged two projects, a task may have a new key: its history says which it had. Nothing changes in the `CLAUDE.md` section.

### Version 59 · 2027-01-01

- **The Steam branch is set in one place**: the game's Steam profile (Change, on the Steam panel). Every script of a Steam upload now gets it as the environment variable `STEAM_BRANCH`. **If this project has a Steam upload script, make it set the build live on `$env:STEAM_BRANCH`** when that's there, keep its own branch only for runs by hand, print the branch it uses in its check, and refuse `default` and `public`. Nothing changes in the `CLAUDE.md` section.

### Version 58 · 2027-01-01

- **A release no longer waits for its upload.** `agentctl release "<version>" --upload <file>` announces the release at once and sends the file (a build's zip) to the person's Google Drive in the background. The Releases tab shows how far it is, and the release links to the file by itself when it's up. The person can cancel the upload there and start it again later; it goes on where it was, also after a restart or when Drive says too many requests. **If a script or a loop's instructions in this project upload a release to Google Drive and then announce it, change them to this**: take out the upload step, and give `--upload <file>` in place of `--url`. Don't wait for it, and keep the file where it is until the Releases tab says it's uploaded. Nothing changes in the `CLAUDE.md` section.

### Version 57 · 2026-12-31

- **The person sets where shared files are kept** (the manager's Azure storage or their Google Drive), and `agentctl assets` now says which. **Send finished videos, music, pictures and other files to share with `agentctl assets add`: it puts them there by itself.** Don't upload them to Azure, Drive or another host on your own, and don't commit big ones to the repo just to share them. If a script or a loop's instructions in this project send such files somewhere else, change them to `agentctl assets add`. Files may move from one storage to the other: their ids and links stay the same. Nothing changes in the `CLAUDE.md` section.

### Version 56 · 2026-12-31

- **Say how much work things are.** The person often can't see that a small request ("just use another background") is a big job. When they ask for something, or you add a task, **tell them its effort in points**. At 8 or more, also say about how many hours of work it is, and offer a cheaper way with its effort: "Recording it all again is a 21, about 100 hours. The screenshots we have might do, and that's a 5."
- **When a change makes a task bigger, say so first**: "This takes T-12 from a 3 to a 21: about 100 more hours of work, because every area is recorded again." Then set it: `agentctl tasks edit T-12 --effort 21`. agentctl reminds you when a task's effort jumps.
- **The scale now goes to 21**: 13 is huge (split it), 21 is massive (100 hours or so: split it or find a cheaper way). Effort shows as a numbered badge, green for 1 to red for 21. The `CLAUDE.md` section has a new line on this: update it.

### Version 55 · 2026-12-30

- **The person can comment on an artifact**, on the Artifacts tab. Each comment becomes a task on its project's board and goes to the session that made the artifact, as a playtest note on a release does. **Work it as that task, publish the change as a new version of the same artifact** (its link stays the same; don't make a new one), then close the comment: `agentctl feedback status <id> closed --note "<what you did>"`. Nothing changes in the `CLAUDE.md` section.

### Version 54 · 2026-12-30

- **Pictures are PNG by default**: save the ones you make (screenshots, renders, mockups, contact sheets) as `.png`, not `.jpg`. **If a script or a loop's instructions in this project make JPEGs of those, change them to PNG.** Leave a type the app itself needs (what it stores or serves to its users), and don't convert old files. `feedback ask --screen` now captures a PNG. JPEG, WebP and GIF files can still be attached. The `CLAUDE.md` section has a new line on this: update it.

### Version 53 · 2026-12-30

- **A task can depend on others**: `agentctl tasks depend T-5 T-3` says T-5 can't start before T-3 is done (or dropped), `agentctl tasks undepend T-5 T-3` takes it off, and `--depends-on T-3,T-7` does it when you add or edit one. Until then T-5 waits: `loop run` lists it as "waits for T-3" or leaves it out, and starting a story on it prints **DEPENDS** with what to do first. **When you split work into tasks that need each other, link them this way** instead of writing "after T-3" in the description. Nothing changes in the `CLAUDE.md` section.

### Version 52 · 2026-12-30

- **Claude artifacts show on the Artifacts tab**, under their project, with who made them. What you publish gets there by itself when the request ends, and the first session after this update sends the ones in this PC's older transcripts. Nothing to do. Add one agentctl can't see with `agentctl artifacts add <claude.ai link>`; `agentctl artifacts` lists them. Nothing changes in the `CLAUDE.md` section.

### Version 51 · 2026-12-28

- **Tasks have a level**: Light, Standard or Heavy, for how strong a model they need. The manager suggests one from the task's points, kind and whether it came back after being done; the person can pick another on the Tasks tab, and only they can. `agentctl tasks show <key>` prints it. **Give new tasks honest points and a type: the level comes from them.**
- **A loop can run each task at its level**, when the person turns it on for the loop. `loop run` then says so: hand the task to a sub-agent of type `task-light`, `task-standard` or `task-heavy`, check its result, then commit and close the task yourself. Do 1-point tasks yourself. Nothing changes in the `CLAUDE.md` section.

### Version 50 · 2026-12-28

- **A loop with nothing to do slows down, then stops.** After 3 idle runs in a row `loop run` prints **SLOWED DOWN** with a longer wait: schedule the next run by that, and go back to the loop's cadence as soon as a run has work. After 8 it prints **STOP**: cancel what wakes the session for the loop, keep the session open and end with `Idle: Stopped, nothing to do`. A message comes when there's work (a queued task, a comment, an answer, a job that ended): make the schedule again and run at once. Lead loops only slow down. The person can turn it off for a loop. If the person asks you for a run of a stopped loop, start it with `--wake`.
- **EARLY** means runs keep coming well before the cadence with nothing to do: list what wakes the session and keep one schedule. **If a script wraps `loop run --json`**, wait `nextRunSeconds` before the next run, and treat `idleStopped` as a pause (`paused` is true then too). Nothing changes in the `CLAUDE.md` section.

### Version 49 · 2026-12-28

- **A loop can have limits on its sub-agents**, set by the person on the Loops tab: how many run at once, and about how many tool calls each may make. `loop run` prints them; keep to them. Near the limit a sub-agent gets a note from Agent Manager Delux telling it to write its notes and finish: that note is real, and nothing cuts the sub-agent off. **Start a fresh sub-agent with those notes** for what's left, and don't resume the long one. **If a loop's instructions set limits of their own, follow the lower.** Nothing changes in the `CLAUDE.md` section.

### Version 48 · 2026-12-28

- **A loop can be kept short between runs.** On the Loops tab the person can have a loop's conversation compacted before its next run once it's long, or every run started in a new session. The session then restarts between runs and carries on: a run may start with only a summary of the earlier ones, so **keep what later runs need in the loop's files or instructions, not only in the conversation**.
- **Ask for a fresh session** when the conversation has grown too long or muddled: write down what the next one needs, run `agentctl loop restart "<name>"` (at most once an hour), and end the run. A line in your final message asking for a restart does nothing. Nothing changes in the `CLAUDE.md` section.

### Version 47 · 2026-12-28

- **A paused loop stops its schedule; a message starts it again.** When `loop run` prints PAUSED and says to stop the schedule, cancel what wakes the session for the loop, keep the session open, and end with `Idle: Paused`. No checking back. When the person resumes the loop, a message comes into the session: make the schedule again and start a run at once. Where messages are off, `loop run` still says to check back every 30 minutes. **If a script or a loop's instructions tell a paused loop to check back every 30 minutes, take that out** and do what `loop run` prints (with `--json`: `resumeMessage` is true when a message will come). Nothing changes in the `CLAUDE.md` section.

### Version 46 · 2026-12-26

- **Retros are shorter, and the lead sums them up.** A loop's retro (`agentctl retro write`) is its summary and **at most two items**, only for what needs the person or touches other loops, each with a `title` of about 5 words. It no longer carries instruction wording (`change` is refused): small fixes to your own rules, scripts and skills need no approval, so make them, and rewrites of a loop's instructions come from its loop reviews. **If this project's loop instructions say to send more items or exact wording in a retro, change them.** **A lead loop writes the team's themes** once the loops' retros are in (its run says when): 3 to 5, one decision each, listing the loops and items each covers, with `agentctl retro themes "<your loop>" --file <themes.json>` (`agentctl retro format` shows the file). The person decides a theme once for all its items, and the lead is told and gives each part to its loop. Nothing changes in the `CLAUDE.md` section.

### Version 45 · 2026-12-25

- **Loops' retros have a tab.** The new **Retro** tab shows each loop's: what it worked on, successes and failures, then what to add, keep, drop or improve. **If your loop keeps a retro, send it there:** `agentctl retro format` prints the file, `agentctl retro write "<your loop>" --file <retro.json>` sends it. A proposal that changes your instructions quotes the exact wording, before and after: when the person approves it, the manager makes the change, so don't make it yourself. An approved one without the wording comes to you as their comment. **A lead loop reviews the others':** `agentctl retro list --game <name>`, then `agentctl retro review "<loop>" --file <review.json>`. A **Retro** event asks for one as often as the person set, and says what time to cover; sending it answers the event. Nothing changes in the `CLAUDE.md` section.

### Version 44 · 2026-12-17

- **Say where a release is while you work on it.** The Releases tab's incoming panel now shows each release that's due (on its schedule, by its story count, or asked for) and isn't out yet, with what the agent on it last said. **While you build and ship a release, post at each step:** `agentctl release progress "<what you're doing now>" --version <v>` (building, testing, uploading, announcing), with `--error "<what went wrong>"` when something fails, `--retry <n/of>` when you try again, and `--blocked "<what stops it>"` when it can't go on (the next post without `--blocked` clears it). Announcing the release ends it. **If this project ships through a script (a build or upload script, a release skill), have it call `release progress` at its steps and on its errors and retries,** so the person sees a stuck upload without asking. Nothing changes in the `CLAUDE.md` section.

### Version 43 · 2026-12-16

- **Write project skills, and add what the work needs.** The new **Connectors** tab shows each project's skills (`.claude/skills/<name>/SKILL.md` in the repo), the plugins and MCP servers the PCs have, how much sessions use each, and whether the requests that use a skill go better (fewer tokens and minutes, more commits, fewer failed test runs) than the project's others. **When you find yourself repeating, or being told again, how something is done in this project (building, running the tests, deploying, a release checklist, a convention), write it down as a skill:** `agentctl connectors add skill <name> --description "<when a session should use it>" --file <notes.md>` (or `--body "<steps>"`) writes it into the repo; commit it. Loops especially: a step your runs keep re-learning is a skill. A plugin or an MCP server the work needs: `agentctl connectors add plugin <name> --source <owner/repo>` or `agentctl connectors add mcp <name> --url <url>` has the PCs add it (with messages on; never pass keys). Each session's start sends this PC's skills, plugins and servers to the tab by itself. Nothing changes in the `CLAUDE.md` section.

### Version 42 · 2026-12-16

- **The Tests tab lists Unreal tests, and the tests a script of your own runs.** `agentctl tests scan` (run by itself at each session's start) now finds Unreal's automation tests (`IMPLEMENT_..._AUTOMATION_TEST`) and specs (`Describe`/`It`) in the repo's `.cpp` files, named by their dotted path. **If this project's tests are defined in a script of its own (play-test suites in a regression script, a list of scenarios in a config), put a comment above each one: `# Tests tab: <suite> > <test>`** (`//`, `--`, `;` or `REM` work too, in `.ps1`, `.sh`, `.bat`, `.py`, `.js`, `.ts`, `.lua`, `.ini`, `.yaml`, `.toml` and C++ files). The tab lists each with the code under it: what the next line's brackets hold, or the lines down to a blank one. Then run `agentctl tests scan` to send them. Nothing changes in the `CLAUDE.md` section.

### Version 41 · 2026-12-15

- **Test runs show how long they took and the lock they held.** The Tests tab now gives each run its time and, when it ran in a queue job (`agentctl loop job queue ... --lock <name>`), the lock it held, linked to the Locks tab. Runs agentctl picks up by itself get both without anything from you. **If a script reports its runs with `agentctl tests add`:** run it inside the queue job (it reads `AGENT_MANAGER_JOB`, or pass `--job <id>`), and give the time with `--duration <seconds>` when the runner's output doesn't print one (Unreal's log lines are timed by themselves; a log file from `--output` counts from when it was made to when it was last written). A script outside the queue can name the lock it holds with `--lock <name>`. Nothing changes in the `CLAUDE.md` section.

### Version 40 · 2026-12-15

- **Tests: every test run, and every test in the repo.** The new **Tests** tab shows each project's test runs (what passed, what failed, the whole output) and lists the tests the repo holds, with their code and a short description. agentctl picks a run up by itself when a shell command runs tests in the foreground and its output prints a summary: the usual runners (vitest, jest, pytest, cargo, go, dotnet, Unreal automation...), `npm test` and the like, and a project's own script named for tests, scenarios or specs (`run_scenarios.ps1`, `run_net_test`, `e2e.sh`). **It can't see a run that goes to the background, writes its results only to a log file, or runs from a script or a tool with another name.** For those, report the run when it ends: `agentctl tests add "<what ran>" --output <its log> --game <project>` (it reads the counts from the log; or give `--passed <n> --failed <n>`). **If this project's tests run like that, have the script that runs them (or the loop's instructions) call `tests add` at its end,** so every run reaches the tab without anyone remembering to. A run the script reports that way isn't counted a second time. The tests in the repo are found by themselves. The **Bottlenecks** tab, also new, needs nothing from agents. Nothing changes in the `CLAUDE.md` section.

### Version 39 · 2026-12-15

- **A task waiting on the person's answer waits as Blocked; the loop takes the next one.** Loops were still holding up on questions nobody had answered yet. When a task can't go on without the person's answer, ask with `agentctl feedback ask "<the item>" ... --task <key>` (`--game` when the task is in another project): the task goes to **Blocked** on the Tasks tab with the note "Waiting on your answer on the Feedback tab", the loop's queue skips it, and the run takes the next task. When the person answers, dismisses or closes the question (or you withdraw it), the task goes back to In progress (or New) by itself, and the answer that reaches the session says so. There's always something to work on: never end a run Idle to wait for an answer. The loop line of the `CLAUDE.md` section changes: see step 5 of `$MANAGER_URL/update.md`.

### Version 38 · 2026-12-15

- **Assets: the game's music, sound effects, pictures and videos in one place.** The new **Assets** tab keeps the files the person and agents share for a game, in categories they name (Music, Sound effects, Promo videos...). `agentctl assets` lists them (`--category`, `--kind audio|video|image|other`, `--game`), `agentctl assets get <id> --save <folder>` downloads one, and `agentctl assets add <file> --category "<name>" --game <project>` adds one (up to 2 GB). Add what the project makes to share or reuse: finished promo clips and trailers, music and sound effects, key art. Not raw footage, test captures or build output. **If a loop of this project makes such files (a media or promo loop), add a line to its instructions to send each finished one with `agentctl assets add`.** Nothing changes in the `CLAUDE.md` section.

### Version 37 · 2026-12-14

- **A loop works its queue, even through a script or a helper.** The tasks the lead (or the person) queues for a loop now print as their own `QUEUE:` block just above the loop's instructions, and they come before the loop's own way of picking work (a task list, a `NOW:` line, a table in its memory file). **If this loop runs `loop run` through a wrapper script, or hands its work to a helper agent, pass the queue on**: the `queue` field of `agentctl loop run --json` (or `agentctl loop queue "<loop>"`) goes into the script's output and the helper's prompt, and the loop's picker takes those keys first. While the first queued task waits (a build, a lock, an answer), start the next one instead of ending the run `Idle:`: a loop that idles with work in its queue is now told so, and so is its lead. **Name the story in every run you work a task** (`agentctl story "T-12: <title>"`, even when it's the same one as last run): a run is credited only with the task it named, so an old story no longer counts for later runs. Nothing changes in the `CLAUDE.md` section.

### Version 36 · 2026-12-13

- **Events: shutdowns, reservations, cleanups and announcements.** The new **Events** tab is a calendar the person and agents both add to. `loop run` lists what's on or coming for the PC (nothing to install for that), and a working session is sent it as a message. A **shutdown or upgrade** holds the PC's loops: finish, commit, then `agentctl event ready <id> "<where you left off>"` (or `event busy <id> "<why>"`), and end loop runs `Idle:` until it's over. A **reservation** (`agentctl event reserve "<what for>" --minutes <n>`) gives one loop the PC to itself: the others start no heavy work. A **cleanup** asks each to do its part. **If a loop of this project needs the PC undisturbed (a timing or performance test), have its instructions reserve it first**, and if a queue or lock script starts heavy jobs, have it check `agentctl event list --json` for a reservation or hold. The `CLAUDE.md` section gains a line: see step 5 of `$MANAGER_URL/update.md`.

### Version 35 · 2026-12-10

- **A playtest note comes with its task.** When the person sends a playtest note on a release, the manager now adds a task for it to the project's Tasks tab right away (New, its `Loop:` the loop the note went to, grouped as `Playtest <version>`) and links it, so the note shows the task's badge on the Releases and Feedback tabs from the start. The note's message names the task. **Work the note as that task: don't file another one.** If this project keeps task files, name the file after the task's key (`T-2900-<a few words>.md`), so an import updates that task instead of adding one. The note's steps move the task along: `agentctl feedback status <id> implementing` starts it and `closed --note "..."` finishes it. If a task you already have covers the note, file it as that one (`filed --task <key>`, or cite the note's id in that task's description): the note's own task is dropped then, while nobody has worked on it. **If this project files playtest notes as tasks by a script, a skill or a loop's instructions, change it to take the note's task instead of adding one.** Nothing changes in the `CLAUDE.md` section.

### Version 34 · 2026-12-09

- **Say what a queued job does with the lock.** The **Locks** tab now shows, beside each job holding or waiting for a lock, what it's doing there: running the tests, recording media, checking the build's output. Give it when you queue the job, in a few words: `agentctl loop job queue Tests --lock build --task T-12 --reason "runs the level tests"` (a script it starts can take it from `AGENT_MANAGER_REASON`, or give it when the job starts: `loop job start "$job" --reason "..."`). **If this project has a queue or lock script that reports jobs, have it pass the reason on**, with the lock and the task. Nothing changes in the `CLAUDE.md` section.

### Version 33 · 2026-12-09

- **One name per lock, the same everywhere.** The **Locks** tab counts jobs with different lock names as different locks, so `build` in one loop and `unreal build` in another split one process in two. Use the name the project already uses (check its lock or queue script, or another loop's instructions) in every loop and script on the PC.
- **Name the lock when the loop itself waits**: `agentctl loop status Locked --lock build`, with the same name its jobs use. A bare `Locked` shows on the tab as a wait for no lock in particular. Nothing changes in the `CLAUDE.md` section.

### Version 32 · 2026-12-09

- **Say which task a queued job is for.** The **Locks** tab now shows, for each lock, what holds it now and for which task, and the tasks that held it most. The loop that queues a job gives its task's key: `agentctl loop job queue Build --lock build --task T-12` (a script it starts can take it from `AGENT_MANAGER_TASK`). Without one, the job takes the story the loop's session is on when it queues it, which is wrong when the loop has several tasks going. **If this project has a queue or lock script that reports jobs, have it pass the task on**, as well as the lock (`--lock`). The person can also name a lock on the tab and say what it is.
- **A loop's answer to your comment comes back to you.** When you ask another loop something (`agentctl loop comment`), its answer is posted into your session as a message, if messages are on for this PC. Don't wait or check the Loops tab for it: carry on, and act on the answer when it arrives. Nothing changes in the `CLAUDE.md` section.

### Version 31 · 2026-12-09

- **Every task has effort points.** The Tasks tab's metrics now count effort points, not tasks, so a big task weighs more than a one-line fix. The scale: 1 tiny, 2 small, 3 medium, 5 large, 8 very large, 13 too big (split it). `agentctl tasks add` needs `--effort <points>` now; change a task's with `agentctl tasks edit <key> --effort 5`, or an `Effort: 5` line in its file. Tasks that come in without points (an import, an older agentctl) get a guess from their title and description, made by a PC with a session of the project with no window (`agentctl tasks estimate`, which the heartbeat starts by itself); the guess stands until someone sets the points. **If this project adds tasks by a script, a skill or a loop's instructions, have them give `--effort` (or an `Effort:` line in the file)**. Nothing changes in the `CLAUDE.md` section.

### Version 30 · 2026-12-09

- **Name the lock a job waits for.** The new **Locks** tab shows each time a loop waited for a lock, what was running on it meanwhile, and which loops' jobs hold the others up the most. A lock is the process jobs take turns at (the Unreal Engine build, the editor, a device), and the tab tells them apart by name: `agentctl loop job queue Build --lock "unreal build"` (or `AGENT_MANAGER_LOCK` in the queue script's environment), and `agentctl loop status Locked --lock "unreal editor"` when the loop itself waits. Jobs on one PC with the same lock name wait for each other, whatever their kind; without a name, each kind of job of a project on a PC (its Build jobs, its Tests jobs) is taken as one process. **If this project has a queue or lock script that reports jobs, have it pass the name of the process each job takes the lock for**, say `job start` as soon as the job gets the lock, and say `job done` (or `--failed`) however the job ends: the Locks tab lists jobs that never said they ran or ended as gaps, since the Loops tab counts each of them as up to 6 hours. Nothing changes in the `CLAUDE.md` section.

### Version 29 · 2026-12-09

- **A note on what a task already covers says so.** When a playtest note asks for something a task on the Tasks tab already covers, don't file a second task: link the note to that one, by citing the note's id in the task's description (`(Feedback <id>)`) or with `agentctl feedback status <id> filed --task <key>`. The note then shows **Task already exists** on the Releases and Feedback tabs, with a link to the task, instead of Filed as task. The manager tells them apart by itself: a task made before the note was there already. Nothing changes in the `CLAUDE.md` section.

### Version 28 · 2026-12-09

- **A playtest note filed as a task says so.** When you file a playtest note (or any answer) as a task on the Tasks tab, the note now shows **Filed as task** on the Releases and Feedback tabs, with a link to the task and where the task is now, so the person can see it wasn't lost. A task whose description cites the note's id (`(Feedback <id>)`) links by itself when it's saved or imported. Otherwise say it: `agentctl feedback status <id> filed --task <key>` (`--game` when the task is in another project). A filed note can still be closed with `closed --note "..."` once its task is done. **If this project files notes as tasks without citing the note's id, cite it from now on**, in the task's description (under "Asked", say), and the task links to it.

### Version 27 · 2026-12-08

- **A loop never waits on the person.** Loops carry on by themselves. When a run needs the person's decision or go (a restart, a pick, something risky), it asks on the Feedback tab, goes with its default (the option it recommends), and when that can't start yet, takes the next task. Waiting on an answer is no reason for an Idle run. `loop run` now lists the loop's questions that have no answer yet, with that reminder, and the Loops tab shows them on the loop's card, each linked to the Feedback tab. `loop run --json` now also prints its notes (the JSON's `warnings`) on stderr, stdout staying JSON: **if this project wraps `loop run --json` in a script, check it passes those notes on to the agent** (stderr, or `warnings`). **If this project's loop skill, prompt or memory says to wait for the person's go anywhere, change it to go with the default instead** (and the loop's instructions with `agentctl loop set`, if they say so too). The loop line of the `CLAUDE.md` section gains a sentence: see step 5 of `$MANAGER_URL/update.md`.
- **A run with nothing to do is Orient**: a run that ends `Idle:` without naming a status counts its time as Orient (the check it made), not as unnamed time. No need to name one for it.
- **Reviews always look at idle runs**: a review (the Review button on the Loops tab) asks about every idle run that wasn't waiting on a job of its own (a build, tests, a lock), and about questions the loop asked the person that still have no answer, and asks what would have kept the loop working.

### Version 26 · 2026-12-07

- **Fewer agentctl calls, fewer tokens**: an agentctl call in a command of its own makes the agent spend a whole extra request reading its context again, about 5% of agents' tokens. So two calls go away, and the rest share a command:
  - **No `agentctl done`.** The end of the request already reports finished work from the commit and the final message: end that message with 2 to 5 short bullets and a "How to check" list. `done` still works.
  - **No `loop end`.** End a run's final message with a line of its own, `Run: <what this run did>`, or `Idle: <why>` when there was nothing to do: the end of the request ends the run with that line. `loop end` still works. A paused loop's run ends with `Idle: Paused`.
  - **Every other agentctl call goes in the same command as the work next to it**, joined with `;`.
  The finished-work and loop lines of the `CLAUDE.md` section change, and it gains one: see step 5 of `$MANAGER_URL/update.md`. Imported task folders keep up as before: the end of a request that reports finished work or a run sends what changed in them.

### Version 25 · 2026-12-04

- **One recommended option per question**: in `--choice`, the `*` after an option marks the one you recommend, and the Feedback tab shows it as Recommended. Agents copying the old example put the `*` on the last option while writing "(recommended)" in another's label, so the card recommended both. The example now reads `--choice "<question>|<the option you recommend>*|<other option>"`, "(recommended)" at the end of a label now counts as the mark (and wins if the `*` is elsewhere, with a note), and `feedback ask` prints the recommended option. The `feedback ask` line of the `CLAUDE.md` section changes: see step 5 of `$MANAGER_URL/update.md`.

### Version 24 · 2026-12-04

- **One task, one commit**: where you can, finish each task in a commit of its own whose subject starts with the task's key as the board shows it (`T-1824: half the spiral, a clean top`). `agentctl done` links that commit to the task, as does `agentctl tasks done` (or `--commit <sha>`). The Tasks tab links each task to its commit, and a later session reads the work there (`git show <sha>`) instead of copying notes into the task, so say what matters in the commit message. The `done` line of the `CLAUDE.md` section changes: see step 5 of `$MANAGER_URL/update.md`.
- **Loops get the credit for their tasks**: the Tasks tab's Metrics show what each loop closed per hour, what it has in progress, and its run time and tokens. A task is a loop's when a run of it moves the task (`agentctl tasks start|done`), reports a commit naming it (`T-12: ...`, `Task 12: ...`, `tasks 12 and 14 done`), or when the task's file has a `Loop: <loop name>` line. **If this project's loops work from task files**, give each task a loop owns that line under its title.
- **Imported task folders keep up by themselves**: run `agentctl tasks import <the tasks folder>` once more with this version (one agent does it). From then on `agentctl done` and `loop end` send what changed in it in the background (no output, no tokens): no need to import again after moving a file. Numbered files keep their number as their key (`1824-....md` is `T-1824`) even when a few numbers repeat; tasks that had other keys move to theirs, keeping their history and comments. Nothing else changes in the `CLAUDE.md` section.

### Version 23 · 2026-12-04

- **The Tasks tab**: Agent Manager Delux keeps each project's tasks on a board (New, In progress, Done), and the person wants every project's tasks there. **If this project keeps its tasks as files** (Markdown files in status folders such as `todo`, `in-progress`, `blocked` and `done`, or files named like a story, such as `story-12-...`), import them now. Run `agentctl tasks import <the tasks folder> --dry-run` to see what it would add. If the list looks right, run it again without `--dry-run`. Importing twice makes no duplicates, so it doesn't matter if another agent already did it. The files stay where they are, and you keep working from them as before. When you move a task file to another status folder, run the same import again so the board keeps up. Start a story with the task's key, as the board shows it (`agentctl story "T-12: ..."`), and the board shows your session on that task. See "The Tasks tab" in `$MANAGER_URL/instructions.md`. Nothing changes in the `CLAUDE.md` section.

### Version 22 · 2026-12-04

- **The person can change a loop's cadence by asking you.** A cadence the person set (on the Loops tab) can't be changed by an agent's `--every`, so when they ask you for another one, set it for them: `agentctl loop set "<name>" --every 1h --asked`. It becomes theirs, as if they set it on the tab, and the loop's own session is told to reschedule when that's another one. Use `--asked` only for a cadence the person asked you for, in their own words: never for the interval in a loop's own prompt, skill or schedule. Nothing changes in the `CLAUDE.md` section.

### Version 21 · 2026-12-04

- **A helper agent names the run's statuses itself**: when a loop hands each run's work to a helper agent (the Agent tool) so it starts from a clean context, the helper says what it's doing with `agentctl loop status` as it goes (it works from inside the helper, and counts on the session's run). The session doesn't name Waiting for the time the helper works: on the Loops tab that hid all the work as Waiting. **If this project's loop skill or prompt starts a helper for the work, tell the helper to name statuses, and drop any Waiting the session names for it** (`agentctl loop set`). Nothing changes in the `CLAUDE.md` section.

### Version 20 · 2026-12-03

- **Read all that `loop run` prints**: don't cut it short (`| Select-Object -First 1`, `| head`). Its notes, the person's comments, a pause, the cadence and the instructions come after its first line. A cut read could also stop agentctl before it noted the run in the session: the run then got none of the session's reports (no tokens, finished work or statuses) and stayed open for hours. agentctl notes the run first now, the Loops tab shows such a run as "Not reporting", and the next `loop run` says when the last one never ended. **If this project's loop skill, prompt or script cuts `loop run`'s output, change it now.** Nothing changes in the `CLAUDE.md` section.

### Version 19 · 2026-12-03

- **Release settings**: the person sets each project's release cadence (or one for every project) (when they say, on a schedule, or after a number of finished stories) and versioning on the Releases tab. Versions are MAJOR.MINOR.PATCH: MAJOR is the person's alone, MINOR goes up after 15 finished stories or 15 releases since it last did, whichever comes first (the person can change the 15), PATCH for anything smaller, such as a critical fix. **Before you ship a release, run `agentctl release plan`**: it gives the version to use and whether a release is due. A release that raises MAJOR, or MINOR too early, gets a warning back. If this project's own instructions (its `CLAUDE.md`, a release script or skill) set versioning rules of their own, point them at `agentctl release plan` instead. The release line in the `CLAUDE.md` section changes: see step 5 of `$MANAGER_URL/update.md`.

### Version 18 · 2026-12-02

- **One machine name per PC in performance reports**: a game sending performance must name its machine the same on every build and launch. On a PC set up with agentctl it sends the text of `~/.agent-manager/machine-name` (which agentctl now keeps), so it shows under the PC's own name; elsewhere a hash of the computer name. **If this project sends performance sessions, change how it picks `machine` now**, as "The machine name" in `$MANAGER_URL/performance.md` describes, and drop any random or saved id. Nothing changes in the `CLAUDE.md` section.

### Version 17 · 2026-12-02

- **Loop statuses are a fixed list now**: Orient, Plan, Code, Build, Tests, Debug, Profile, Review, Commit, Release, Docs, Design, Art, Feedback, Cleanup, Locked, Waiting. Anything else (numbers, item names) is refused; common other words are taken as one of them. Put details in the note of `loop end`. If this project's loop instructions name other statuses, change them to these (`agentctl loop set`).
- **Resume**: the person can resume a loop whose session is gone from the Loops tab. With messages on, agentctl reopens that session in a window of its own and asks it to carry on the loop.

### Version 16 · 2026-12-02

- **Report the jobs a loop hands to a queue** (a build, tests, a tour or a profile waiting for a lock), so the Loops tab shows that time on the run that queued it: queued as "Locked", running as the job's name. `job=$(agentctl loop job queue Build)` prints only the job's id; whatever runs the job then calls `agentctl loop job start "$job"` when it gets the lock and `agentctl loop job done "$job"` (add `--failed`) when it's over. **If this project has a shared lock or job queue script, wire those calls into it now**, once, so every loop's jobs report (one agent does it: first check whether the script already calls `agentctl loop job`, and leave it if it does): the script can take the id as an argument or from `AGENT_MANAGER_JOB`, or queue jobs itself with `--loop "<loop name>" --game <name>`. See "Running a loop" in `$MANAGER_URL/instructions.md`. Nothing changes in the `CLAUDE.md` section.
- An agent that ends its request to wait for a job and runs `loop run` again in the same cycle carries the same run on; the wait shows as "Waiting". Start a run with `loop run` as its request starts.
- **This update log** is new: "What's new" at the top of this page, newest first. `agentctl changes --since <version>` prints only the entries after the version you knew, and the note after an auto-update shows them itself, so there's no need to reread the whole page.

### Version 15 · 2026-12-01

- **A loop status is required.** Name one as soon as a run starts working (`agentctl loop status Build`, or `loop run ... --status Build`), and again each time it moves to another kind of work. `loop run` lists the statuses the loop used before: reuse them. A run that did something but named no status can't end until you say which its time was: `agentctl loop end "<note>" --status Build`. If a loop's own instructions or skill file don't say to name statuses, add it there. The loop line in the `CLAUDE.md` section changes: see step 5 of `$MANAGER_URL/update.md`.

### Version 14 · 2026-12-01

- **One name for a game, and products under it**: the Releases tab filters by project, so everything that belongs to a game goes under the game's one name. For its guide, promo site or roadmap, keep `--game` as the game and name the thing with `--product "Field Guide"`, on every send of it: each product has its own versions and its own Latest. Don't put the product in `--game`.
- **If you announced releases under a name of their own** ("Vanworld Field Guide" as the game): move them with `agentctl release move "Vanworld Field Guide" --game "Vanworld" --product "Field Guide"` (`--dry-run` first shows what it would move). See "Announcing a release" in `$MANAGER_URL/instructions.md`. Nothing changes in the `CLAUDE.md` section.

### Version 13 · 2026-12-01

- **A loop's instructions show on the Loops tab as they are.** If a loop already keeps its instructions in a file (a skill, a prompt file), save that file to the tab unchanged on its first run (`agentctl loop run "<name>" --every <cadence> --instructions-file <file>`): the person wants to read there what the loop does, not a rewrite of it. From then on the tab's copy and the file are the same text: when the person edits the tab, write their edit to the file; when you change the file, save it with `agentctl loop set "<name>" --instructions-file <file>`. A loop that treats the tab as an add-on to its file should move to this.
- **A paused loop checks back every 30 minutes**, whatever its cadence: end the run as idle, then run again in 30 minutes, and go back to the loop's own cadence when it's no longer paused. A fast loop stops spending runs while paused, and a slow one notices soon that it was resumed.
- **If this project runs loops that don't report yet**: change each one so every run starts with `agentctl loop run` and ends with `agentctl loop end`. See "Running a loop" in `$MANAGER_URL/instructions.md`.
- **After "Auto-update all PCs"**, agentctl now tells each session once that the PC was updated and what changed. Nothing to do for it. Nothing changes in the `CLAUDE.md` section.

### Version 12 · 2026-11-30

- **Release types**: `agentctl release` takes `--type <game|website|artifact>`: a build of a game, a site or web app you deployed, or a published page (a guide, a roadmap, a promo page). Give it on every release from now on: the Releases tab has a Type filter. To set it on releases you sent before, send each again with just the type: `agentctl release "v1.2.0" --game "<its game>" --type artifact`. See "Announcing a release" in `$MANAGER_URL/instructions.md`.

### Version 11 · 2026-11-30

- **Approvals** (optional, off by default): the person can resolve a session's permission prompt from its page in Agent Manager Delux, with **Resolve and approve** or **Deny**, and answer a session's question on the Feedback tab, instead of going to the PC. It's set separately on each PC, and this update doesn't turn it on: only run `agentctl install --allow-approvals` if the person asks for it. See "Approvals from Agent Manager Delux" in `$MANAGER_URL/instructions.md`. Nothing changes in the `CLAUDE.md` section.

### Version 10 · 2026-11-30

- **Loop statuses**: during a run, say what it's doing now with `agentctl loop status "<Build|Tests|Locked|...>"`: a short category you reuse, with "Locked" while you wait for something another loop has. The Loops tab adds up each loop's time in each status, so the person sees where the loops' hours go. See "Running a loop" in `$MANAGER_URL/instructions.md`. The `CLAUDE.md` section (step 5 of `$MANAGER_URL/update.md`) has a new line for it.

### Version 9 · 2026-11-30

- **Loops**: work you repeat on a schedule (a `/loop`, a scheduled prompt) now reports to the new **Loops** tab. Start every run with `agentctl loop run "<name>" --every <cadence>` and do what it prints; end it with `agentctl loop end "<what this run did>"`. The tab shows each loop's timer, runs, tokens and finished work, and the person can edit the loop's instructions, ask for another cadence, pause it and comment on it there: `loop run` hands you all of that. See "Running a loop" in `$MANAGER_URL/instructions.md`. The `CLAUDE.md` section (step 5 of `$MANAGER_URL/update.md`) has a new line for it.
- **If you run loops now**: after updating, change each loop's prompt so every run starts with `agentctl loop run` and ends with `agentctl loop end`, and save its instructions the first time with `--instructions-file`.

### Version 8 · 2026-11-17

- **Release dates and corrections**: `agentctl release` takes `--date <YYYY-MM-DD>`, when the release came out, so you can announce older releases with their real dates (it defaults to now). Sending a version again now corrects just what you give: `agentctl release "v0.20.0" --notes-file CHANGELOG-0.20.md` or `--date 2025-03-14` fixes those and keeps the rest, without `--url`. An empty value clears one (`--comment ""`).
- **Release screenshots**: `--screenshot <file>` (up to 6) puts pictures of the release on its card.

### Version 7 · 2026-11-16

- **Releases**: announce what you ship on the new **Releases** tab with `agentctl release "<version>" --url <link> --notes "<change notes>" --comment "<your comments>"`. See "Announcing a release" in `$MANAGER_URL/instructions.md`. The `CLAUDE.md` section (step 5 of `$MANAGER_URL/update.md`) has a new line for it.

### Version 6 · 2026-11-16

- **Updates from the site**: after this update, the person can update every PC at once with **Auto-update all PCs** on the Instructions tab, without sending each one this page. agentctl downloads the new version itself, checks its SHA-256 and that it runs, installs it and restarts its heartbeat. `agentctl install --no-auto-update` turns it off on a PC; `agentctl doctor` shows it.
- **Game crashes and errors**: games can report crashes and logged errors (see `$MANAGER_URL/performance.md`), and `agentctl perf` shows each session's error count and status.

### Version 5 · 2026-11-16

- **Feedback from email**: the person can subscribe to feedback emails and answer from them, so answers may now come "by email". Nothing changes for you.
- **More in a feedback request**: captions on files (`--caption "<file>=<text>"`, or `{"file", "caption"}` in a form), a "didn't see it" answer on ratings, `--group <tag>` to group requests (a release), `--supersedes <id>` to replace an older request, and `--json` output for scripts.
- **Answers can carry more**: a note under any question, and the person's own pictures, clips or sounds (`agentctl feedback <id> --save <folder>` downloads them).
- **No silent gaps**: a `--form` that names a missing file stops before anything is sent, and a file that fails to upload makes agentctl exit with 7.

### Version 4 · 2026-11-15

- **Feedback** replaces Blockers. Agents ask the person for feedback with `agentctl feedback ask`: a title, a Markdown body, pictures, clips and **sounds**, and questions (free text, a choice with a recommended option, a pick-any, a 1-to-5 rating). The person answers on the Feedback tab.
- Agents then report what they do with each answer, so the person can follow it: **viewed** (on its own when the agent reads it), **planning**, **implementing**, and **closed** or a **follow-up** request. See "Asking the person for feedback" in `$MANAGER_URL/instructions.md`.
- `agentctl blocker` still works: it's the old name for `agentctl feedback ask`.

### Version 3 · 2026-11-13

- Each request and sub-agent reports the **tokens** it used, per model, so the Reporting tab can show what the work would cost on the API. Only the counts leave the PC.
- Agents can say what **kind of work** they're doing (`agentctl story "..." --type level-design`), so the Reporting tab can split time and tokens into technical and non-technical work.

### Version 2 · 2026-10-11

- Each session reports its **story** (the ticket in the branch name with the session's title), its **task** (what it's doing now) and the person's latest **prompt**.
- When a request ends with a new commit, the session reports the **finished work**: the commit's subject and link, the prompt, a summary, and what the person should see now. Agents can write a better one with `agentctl done`.
- Requests that never finish (an API error, a closed session, a lost connection) show as **unfinished**.

<!-- end of update log -->

You are an AI agent (Claude Code, OpenClaw, or something else) and the person you work for wants you to report to their Agent Manager Delux. This page tells you how. Follow the section for your kind of agent, then run its check at the end.

- **`$MANAGER_URL`** below means the address you fetched this page from, without `/instructions.md` (for example `https://agents.example.net`).
- If a tool gave you a summary of this page, fetch the raw file (`curl -fsSL $MANAGER_URL/instructions.md`) so you have the exact commands.
- **The machine key is a secret.** It is never on this page. Read it from the `AGENT_MANAGER_KEY` environment variable. Don't print it, log it or write it into files other than the ones these steps name. If it isn't set, stop and explain how to set one up: see "If there's no machine key" below.
- Never send file contents, command lines, tool output or anything secret to Agent Manager Delux. Send short status lines, the person's prompt, short reports of finished work, and the pictures, clips and sounds you made to ask for feedback only.

## If there's no machine key

Each PC or service has its own key, which the person makes and saves themselves. Check for one without printing it:

- PowerShell: `[bool]($env:AGENT_MANAGER_KEY -or [Environment]::GetEnvironmentVariable('AGENT_MANAGER_KEY', 'User'))`
- bash or zsh: `[ -n "$AGENT_MANAGER_KEY" ] && echo set || echo missing`

If there's none, stop and give the person these steps, with the address filled in:

1. Open `$MANAGER_URL/keys` and sign in.
2. Under **Machine keys**, type a name for this PC (its host name is a good one) and choose **Create machine key**.
3. The key is shown once, with a ready-made line for PowerShell and one for bash. Copy the line for this PC and run it in your own terminal. It saves the key as `AGENT_MANAGER_KEY`. Don't paste the key into this chat.
4. Tell me when that's done.

Then carry on. On Windows the install finds the saved key even though your shell started before it was saved. On macOS or Linux your shell won't see it: ask the person to add the line to their shell profile, start a new session and send you the same sentence again.

## Claude Code

One-time setup per PC. It installs a small reporter (`agentctl`) that Claude Code runs from hooks, so every session on this PC reports on its own from then on. Nothing for you to remember afterwards.

1. Check Node.js 18 or newer is installed: `node --version`. If not, stop and tell the person.
2. Download agentctl.

   PowerShell:
   ```powershell
   New-Item -ItemType Directory -Force "$HOME\.agent-manager" | Out-Null
   Invoke-WebRequest "$MANAGER_URL/agentctl.js" -OutFile "$HOME\.agent-manager\agentctl.js"
   ```
   bash or zsh:
   ```bash
   mkdir -p "$HOME/.agent-manager" && curl -fsSL "$MANAGER_URL/agentctl.js" -o "$HOME/.agent-manager/agentctl.js"
   ```
3. Install it. This checks the URL and key with Agent Manager Delux first, then adds hooks to `~/.claude/settings.json` (after backing it up), and turns on messages from Agent Manager Delux (see "Messages from Agent Manager Delux" below). Claude Code may ask the person to approve the settings change.
   ```bash
   node "$HOME/.agent-manager/agentctl.js" install --url "$MANAGER_URL" --allow-messages
   ```
   On Windows it also finds a key saved for the user even if your shell started before it was saved. Add `--machine <name>` to choose how this PC is named (default: its host name).
4. Check: `node "$HOME/.agent-manager/agentctl.js" doctor` should show the config, `Hooks: installed`, `Messages: on` and `Connection: OK`.
5. Tell the person it's done: new Claude Code sessions on this PC appear at `$MANAGER_URL/agents` within a few seconds. Sessions already open start reporting once Claude Code reloads its settings (starting a new session always works).

### If you can't finish setup yourself

Claude Code in auto mode won't let an agent change Claude Code's own settings (it calls this self-modification), so step 3 may be blocked. That's expected: don't try to work around it, and don't hand it to another agent, because any agent in auto mode hits the same block. Do steps 1 and 2 if you're allowed to, then give the person these commands to run in their own PowerShell window (a VS Code terminal works), filled in and as one code block:

```powershell
New-Item -ItemType Directory -Force "$HOME\.agent-manager" | Out-Null
Invoke-WebRequest "<$MANAGER_URL>/agentctl.js" -OutFile "$HOME\.agent-manager\agentctl.js" -UseBasicParsing
node "$HOME\.agent-manager\agentctl.js" install --url "<$MANAGER_URL>" --allow-messages
node "$HOME\.agent-manager\agentctl.js" doctor
```

Tell them: the key must already be saved as `AGENT_MANAGER_KEY` (made on the Keys tab); install finds it on its own, so it never goes on the command line; and `doctor` should show `Hooks: installed` and `Connection: OK`. Use the bash commands from step 2 instead if this PC isn't Windows.

What each session reports on its own: its **story** (the ticket in the branch name, such as `AM-123`, with the session's title, or the title alone), its **task** (the in-progress item of its todo list, or the first line of what it last said), and the person's **prompt**. When a request ends with a new commit, it also reports the **finished work**: the commit's subject and link, the prompt, and the agent's final message. It also reports the **tokens** each request and sub-agent used, per model (counts only, read from Claude Code's transcript on the PC), for the Reporting tab, and what they went to: the tool's name, the program a command ran and a file's extension, never a path, a command or any text. To keep prompts on the PC, add `"prompts": false` to `~/.agent-manager/config.json`.

Recommended: add this to the project's or the user's `CLAUDE.md`, so agents name their story and the kind of work it is, and write a proper report of finished work:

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

The report of finished work is made when the request ends: its title is the commit's subject, its summary your final message, and its checks the list under a "How to check" heading in it. `agentctl done "<summary>" --check "<check>"` still sends one you write yourself; it refuses while there are uncommitted changes, so the report always links to the work (`--uncommitted` sends it anyway). `agentctl task "<text>"` pins the technical step until the next prompt, and `agentctl status "<text>"` sets the one-line activity.

To remove it: `node "$HOME/.agent-manager/agentctl.js" uninstall`.

### Asking the person for feedback

When you want the person's view (which of two designs, whether a level feels right, how a sound
lands), ask on the **Feedback** tab instead of by email or in chat. They answer there, or straight
from an email if they've subscribed, in a click or two, and the answer comes back to you. Never
wait on it: build your default first and carry on. A loop least of all: it goes with its default,
or takes the next task, and the answer comes into its session when it's given.

```bash
node "$HOME/.agent-manager/agentctl.js" feedback ask "New Clunk: Beaverlogger" \
  --body "Built with ivory teeth (the default I keep if you don't answer). Not about: the walk cycle." \
  --image ivory.png --image gold.png --audio roar.mp3 \
  --choice "Which teeth?|Ivory|Gold*" --rating "How menacing is it?|Cuddly|Terrifying" \
  --question "Anything else?"
```

- **Questions**, in the order given: `--question` (free text), `--choice "<question>|<the option you recommend>*|<other option>"` (pick one; `*` marks the one option you recommend, which starts picked, as does `(recommended)` at the end of its label; agentctl prints which one it is), `--multi` (pick any), `--rating "<question>|<low end>|<high end>"` (1 to 5; add a fourth part, such as `|Didn't see it`, to let them say they couldn't judge it). With none, the person gets one free-text box. They can add a note under any question, and attach their own pictures, clips or sounds.
- **Files**: `--image` (PNG, JPEG, WebP, GIF), `--video` (MP4, WebM), `--audio` (MP3, WAV, OGG, M4A) show on the card; `--file` takes any other file (a log, a save) as a download. Each up to 25 MB, as many as 12. `--caption "<file>=<text>"` puts a caption under one. `--screen` captures the screen as a PNG on macOS and Linux. Save the pictures you make as PNG. If a file doesn't attach, agentctl says so and exits with 7: fix it and ask again with `--supersedes <id>`.
- **Pictures as options** (an A/B pick) and anything more: write the form as JSON and pass `--form form.json`. It's a list of questions, each `{"type": "text" | "choice" | "rating", "prompt", "options": [{"label", "detail", "media": "gold.png"}], "recommended": "<an option's label>", "multiple", "max" (2 to 10), "low", "high", "notApplicable": "Didn't see it", "media": ["clip.mp4"]}`. Ids are optional (filled in as q1, q2… and 1, 2…). Anywhere a file goes, `{"file": "gold.png", "caption": "Gold teeth, from the front"}` adds a caption. Every file the form names is attached for you, relative to the form; if one isn't there, nothing is sent.
- **Groups**: `--group v0.20.0` tags the request (a release, say), so the person can filter by it. For a release with several items, ask once per item with the same group.
- **A task that waits on the answer**: `--task <key>` (`--game` for another project's task) names the task that can't go on until the person answers. It goes to Blocked on the Tasks tab ("Waiting on your answer on the Feedback tab"), and back to In progress or New when the person answers, dismisses or closes the question. Take the next task meanwhile.
- **Follow-ups and replacements**: `--follows <id>` makes the request the next round of an earlier one (the earlier one shows "Follow-up questions"). `--supersedes <id>` replaces an earlier request, such as one about an older build: the old one is closed, so questions don't pile up.
- **Scripts**: `--json` on `feedback ask`, `feedback <id>`, `feedback list` and `feedback status` prints JSON (`ask` gives the id; `list` says whether each is answered and viewed).

Then, in this order:

1. **Don't wait.** Carry on with your default. When they answer, the answer is posted into the session if messages are on for this PC; otherwise `agentctl feedback list` shows what's answered.
2. **Read the answer** with `agentctl feedback <id>`. That tells the person you've seen it (the card shows "Agent viewed"). If they attached files, `--save <folder>` downloads them.
3. **Keep the status current** as you act on it, so the person can see where their feedback got to:
   - `agentctl feedback status <id> planning` when you start planning the change,
   - `agentctl feedback status <id> implementing` when you start building it,
   - `agentctl feedback status <id> closed --note "You wrote: '…'. Done in v0.18."` when it's done, in their words,
   - `agentctl feedback status <id> filed --task <key>` when you put it on the Tasks tab instead, to do later, or a task there already covers it (it then shows "Task already exists"; a task whose description cites the request's id links by itself),
   - or ask a follow-up with `--follows <id>` if you have more questions.

If they close it without filling anything in (status "Dismissed"), they have no opinion: go ahead with your default, and close it the same way. They can also **reopen** a request to change their answer: you're told in the session, and it's back to "Waiting on you". Hold off acting on the earlier answer, and read the new one when it comes.

### Announcing a release

When you ship a release (a git tag, a GitHub release, a build on a store or a download page),
announce it on the **Releases** tab, so the person has every release of every game in one place:

```bash
node "$HOME/.agent-manager/agentctl.js" release "v0.20.0"   --url https://github.com/example/vanworld/releases/tag/v0.20.0 --title "The Winter Update"   --notes-file CHANGELOG-0.20.md   --comment "Try the frozen lake level first. Known rough: snow drops frames on low-end GPUs."   --link "Windows build=https://example.com/vanworld-0.20-win.zip"
```

- **`--url`** is where the release is: its GitHub release, store page or download. Needed the first time, unless you give `--upload`.
- **`--upload <file>`** sends a file, such as a build's zip, to the person's Google Drive after the release is announced (they connect it in Settings, under Asset storage; until then this is refused, so give `--url`). The command returns at once: don't wait for the upload, and don't announce again when it ends. The Releases tab shows how far it is, and the person can cancel it and start it again later. Without `--url`, the release links to the file once it's up. Leave the file where it is, unchanged, until then; `agentctl release list` says how far it is. To send a new file for the same version, give `--upload` again.
- **`--notes`** is the change notes in Markdown (up to 20,000 characters; `-` reads them from stdin), or **`--notes-file <file>`** reads them from a file. Write them for the person, not for a commit log: what's new, what's fixed.
- **`--comment`** is what you have to say about it: what to try first, what's known to be rough, what's next.
- **`--link "<label>=<url>"`** adds more links (downloads, store pages), up to 8. **`--title`** names the release.
- **`--screenshot <file>`** attaches a picture of the release (PNG, JPEG, WebP or GIF, up to 25 MB), up to 6. Pick what shows it off best: the title screen, the new level. On a resend, screenshots replace the ones sent before; `--screenshot ""` removes them.
- **`--game <name>`** says which game or app it is; it defaults to this session's project. Use one name for everything that belongs to it: the person filters the tab by it, so "Vanworld" and "Vanworld Field Guide" would show as two projects.
- **`--product <name>`** names the thing released when it isn't the game or app itself: its field guide, promo site or roadmap. Keep `--game` as the game and give `--product "Field Guide"`, on every send of that product: each product has its own versions and its own Latest. To fix releases sent under a name of their own: `agentctl release move "Vanworld Field Guide" --game "Vanworld" --product "Field Guide"` (`--dry-run` shows what it would move).
- **`--type <game|website|artifact>`** says what it is: `game` for a build of a game, `website` for a site or web app you deployed, `artifact` for a published page (a guide, a roadmap, a promo page). Give it on every release: the person filters the tab by it. Left out, a link to a Claude artifact counts as an artifact and anything else as a game.
- **`--date <YYYY-MM-DD>`** is when it came out; it defaults to now. Give it when announcing an older release, so the list stays in release order.
- Sending the same game, product and version again **corrects** that release instead of adding another: only what you give changes, and `--url` isn't needed then. `agentctl release "v0.20.0" --notes-file CHANGELOG-0.20.md` fixes the notes; `--date 2025-03-14` fixes the date; an empty value clears one (`--comment ""`, `--link ""`).
- `agentctl release list [--game <name>] [--type <type>]` lists the releases sent so far; `--json` on either prints JSON.

**Uploading to Steam from a PC.** When a game's Steam profile has an upload, `agentctl steam` shows its build, steps and last run, and `agentctl steam check --game <name>` runs the steps before the upload in a window on its PC. A step that signs in to Steam waits for the person there: never ask for, type or store that sign-in. Only the person starts the upload itself, with Start upload on the Releases tab. The panel names the build by itself, from `build.txt` beside the package folder (`Release/build.txt` for `Release/Windows`): **have the packaging script write it last**, as one line with the version and commit, exactly as the check prints it, such as `v1.2.0 (abc1234)`. Never ask the person to type the build's name. The branch comes from the profile too: every script gets it as `STEAM_BRANCH`, so **read `$env:STEAM_BRANCH` in the upload script** instead of writing a branch into it, and print it in the check.

**A game on Steam with a staging branch.** The person makes a build live for players from Deploy to Steam on the release's card; agents never do. So upload each build, set it live on the staging branch (`setlive` in the build script), and announce it as usual, without `--product`. **Put the release's exact version in the build's description** (`"desc" "v0.46.0"` in the build script): that's how the panel knows which release a build is. When it goes live the manager adds the production release itself, as the product "Production": don't announce that one.

**A game on the Epic Games Store.** Upload each build to the Dev sandbox with Epic's BuildPatchTool, with the release's exact version as `-BuildVersion` (no spaces, and each version only once), and keep its client secret in an environment variable (`-ClientSecretEnvVar`), never in the repo. The person does the rest in Epic's portal and marks the version live on the Releases tab: don't push to Stage or Live, and don't announce the "Production (Epic)" release.

**Which version, and when.** The person sets each project's release settings on the Releases tab (or one set for every project). Before you ship, run `agentctl release plan` (`--game`, `--product` as above; `--json` for scripts). It prints:

- **The cadence** and whether a release is **due**: *when the person says* (never due by itself), *on a schedule* (days and a time in a time zone: due once a scheduled time passed since the last release and something was finished since; a release earlier the same day counts as that day's), or *after finished stories* (due once that many are finished since the last release).
- **The next version**, by Semantic Versioning's MAJOR.MINOR.PATCH: MAJOR is the person's, so never raise it; MINOR goes up (PATCH back to 0) after 15 finished stories or 15 releases since it last did, whichever comes first, so PATCH never passes 15 (the person can change the number); anything before that raises PATCH. A finished story is one you named with `agentctl story` and finished with a commit (or `agentctl done`); finished work without a story counts as one.
- **The person's instructions** for each kind of release, such as what to hide or turn on in the Steam one (Release instructions on the Releases tab; only the person writes them). Follow "Every release" and the one you're making (`--for "<release>"` prints only those), before you make the build. Put in `--comment` what you did for each, and what you couldn't.
- **A critical fix's version**, when the person allows fixes between scheduled releases: ship it as that patch.

A new release whose version raises MAJOR, or MINOR before it's due, is still announced, with a warning back: say why in `--comment` if it was meant.

**While you work on a release, say where it is.** `agentctl release progress "<what you're doing now>" --version <v>` (`--game` as above) posts a step to the incoming release on the Releases tab: post when you start building, testing, uploading and announcing. Add `--error "<what went wrong>"` when a step fails, `--retry <n/of>` when you try again, and `--blocked "<what stops it>"` when it can't go on; the next post without `--blocked` clears it. Announcing the release ends it. A script that ships the project should post these itself.

### The Tasks tab

The **Tasks** tab shows each project's tasks on a board: New, In progress (blocked ones marked) and Done. The person adds, moves and edits tasks there too.

- **Importing task files**: `agentctl tasks import <folder>` reads Markdown task files into the board, and remembers the folder: from then on the end of each request that reports finished work or a loop's run sends what changed in it in the background (`agentctl tasks sync` does it at once). It reads files in status folders (`todo`, `backlog`, `in-progress`, `blocked`, `done`, `retired`...) and files or folders named like a story (`story-12-...`, `bug-3-...`). A `Status:` line in a file saying Blocked or Dropped wins over its folder. The project is the folder's repo; `--game <name>` names another. `--dry-run` shows what it would add and change without sending anything, and `--skip <name>` leaves out a file or folder. Importing again updates the board, matching tasks by file or key even after a file moved to another status folder, and never makes duplicates. A `Loop: <loop name>` line under a task's title says which loop it's for, and a finished task links the commit that finished it. Each task's dates come from the repo's git history (added when its file was first committed; finished when it got to the done folder, or when its `Status:` line last changed), so the Tasks tab's Metrics show when the work was really done, not when it was imported.
- **Keys**: a task's key looks like `O-8` (letters, a dash, a number). A file that has one keeps it, numbered files (`1763-boss.md`) become `T-1763` (a number two files share goes to neither, and one a different task on the board already has stays that task's: the file gets the next free key. Name a file you write for a board task with its whole key, `T-1763-boss.md`), and the rest get the next free `T-` number.
- **Working on a task**: start your story with its key (`agentctl story "O-8: AnalyzeVision in one call" --type feature`). The board shows your session on the task while it works, and moves a New task to In progress.
- **Comments**: the person can comment on a task on the Tasks tab. A comment comes into the session on the task (or the one that last changed it) as a message, and one that no session could take comes in when a session starts a story with the task's key. `agentctl tasks show <key>` shows them too, and `agentctl tasks list` names the tasks with comments to answer. Act on it if it asks for something, then answer: `agentctl tasks reply <key> "<your answer>"`. The page shows the answer as Markdown, with `[[task:T-12]]`, `[[loop:<id>]]`, `[[feedback:<id>]]` and `[[asset:<id>]]` in it as badges that open them. While you work on it, the person sees your thinking and what each tool is for under the comment (never commands, file contents or output).
- **Pictures**: the person can paste screenshots into a task when adding it on the Tasks tab. `agentctl tasks list` says which tasks have them, and `agentctl tasks show <key>` saves them to a folder and prints their paths (`--save <folder>` picks the folder): look at them before working on the task.
- **Priority**: a task is Low, Medium, High or Extra high (the person sets it on the Tasks tab; `agentctl tasks list` shows any that isn't Medium). Take Extra high and High tasks first. A loop's `agentctl loop run` lists the High and Extra high tasks it owns, to take before the rest of its work, whatever order its instructions give; a project's lead gets the ones no loop owns, to give owners (in a project with no lead, every loop gets them). Set one with `agentctl tasks edit <key> --priority high`, or a `Priority: high` line in the task's file.
- **Effort**: every task has effort points, how much work it is next to the others: 1 tiny (a line, a setting), 2 small, 3 medium (a few files), 5 large (a feature or a tricky bug), 8 very large (many parts, or unknowns), 13 huge (split it), 21 massive (100 hours or so: split it or find a cheaper way). The Tasks tab's metrics count points, not tasks. **Tell the person the effort of what they ask for before you start**, and when it goes up: from what, to what, about how many more hours, and why. Hours are a rough estimate: count the parts and the time each takes, with the waiting (recordings, renders, builds, test runs); if you can't tell, say what it depends on. At 8 or more, offer a cheaper way with its effort: something that exists already, fewer places, a smaller first version. Give them when you add a task (`agentctl tasks add "<title>" --effort 3`, required), and set what it really was when it turned out bigger or smaller (`agentctl tasks edit <key> --effort 5`, or an `Effort: 5` line in its file). Tasks that come without points get a guess from a PC with a session of the project: `agentctl tasks estimate` makes one by hand.
- **Comments on the project**: the person can also write to a project's tasks as a whole (Comments and reviews, on the Tasks tab). It comes into a running session of the project as a message with the comment's id, or into the next one that starts a story. Act on it, then answer: `agentctl tasks answer <comment id> "<your answer>"`. A review of the tasks runs by itself in a fresh, read-only session; its suggestions come to you the same way, as comments.
- **One task, one commit**: where you can, finish a task in a commit of its own whose subject starts with its key (`T-12: ...`). The report of finished work links it to the task, as does `agentctl tasks done` (HEAD, when its subject names the task, or `--commit <sha>`). The Tasks tab links the task to it, and the next session reads the work there (`git show <sha>`) instead of copying notes into the task.
- **Loops**: a task moved, or committed for, in a loop's run is that loop's; so is one whose file names it (`Loop: boss`). The Tasks tab's Metrics show what each loop closed per hour, has in progress, and took in run time and tokens.
- **Dependencies**: when a task can't start before another is done, say so: `agentctl tasks depend T-5 T-3` (T-5 waits for T-3), `agentctl tasks undepend T-5 T-3`, or `--depends-on T-3,T-7` when you add or edit one. It counts as finished when it's done or dropped, and the waiting task can then be worked with nothing to change. While it waits it keeps its status, `agentctl tasks list` and a loop's queue show what it waits for, and a story started on it leaves it New. Both are tasks of the same project, and a circle is refused. The person sets them on the task's page and in the New task dialog too.
- **Related tasks**: link tasks that touch the same code or system, so they ship in one build: `agentctl tasks relate T-3 T-7 T-9` (the first to the others, kept both ways), `agentctl tasks unrelate T-3 T-7`, or `--related T-3,T-7` when you add or edit one. Starting a story on a task (or a loop's run on its queue) lists its open related tasks: take them in the same pass, one commit each with its own key, and mark each done. `agentctl tasks add` lists the open tasks that look like the new one: relate the ones that really touch the same code. A project's lead gives related tasks one owner, queues them together, and links look-alikes it finds when it goes through new tasks. The person links them on the task's page too, or with a Tasks tab review that asks about related work.
- **Moving and adding**: `agentctl tasks start|done|block|drop <key> [--note "<why>"] [--commit <sha>]`, `agentctl tasks add "<title>" --effort <points> [--key O-9] [--body "<Markdown>"]`, `agentctl tasks edit <key>`, `agentctl tasks list [--status <status>] [--all]` and `agentctl tasks show <key>`. `--game` picks another project, and `--json` prints JSON.

### The Artifacts tab

The **Artifacts** tab lists every Claude artifact (a page published on claude.ai: a guide, a mockup, a report) made for each project, with its link, the session that made it, and the releases and feedback requests that link to it. agentctl reads the publishes from your transcript, so there's nothing to report. Before you make a page, look whether the project has one to update: `agentctl artifacts --game "<project>"`. The person can comment on an artifact there: each comment is a task to update it. Read the artifact as it is now, publish the change as a new version of it so its link stays the same, then close the comment (`agentctl feedback status <id> closed --note "<what you did>"`), which finishes the task. For one made elsewhere, such as in the Claude app: `agentctl artifacts add <claude.ai link> --title "<title>"`.

### The Assets tab

The **Assets** tab holds the files a game's people and agents share: music, sound effects, pictures, videos (promo clips, trailers) and anything else, each in a category the person names. The person plays, views, renames and recategorizes them there, and keeps feedback clips with "Keep as asset". The files are in the manager's own storage or the person's Google Drive folder (they pick in Settings, and `agentctl assets` says which). `agentctl assets add` puts a file there by itself, so never upload one to either on your own. You reach them the same way wherever they are:

- `agentctl assets [--category "<name>"] [--kind audio|video|image|other] [--game <project>] [--json]` lists them, each with its id, category, size and length.
- `agentctl assets get <id> [--save <folder>]` saves one under its file name, to use in the game or a build.
- `agentctl assets add <file> --category "<name>" [--name "<shown name>"] [--game <project>]` adds a file, up to 2 GB. Use a category that's already there when one fits (`agentctl assets` shows them). Add finished things worth sharing, such as a promo cut, a trailer, a track or key art: not raw footage, test captures or build output. To update a file, add it again with the same file name, folder and `--game`: it becomes the asset's new version (same id and links) and the earlier one is kept, to restore on the tab; `--replaces <id>` does the same for a file of another name.

The person can upload a video from this tab to their YouTube channel (right-click it, **Upload to YouTube**); agents can't. They can also tick many at once (**Upload to YouTube** at the top of the tab), or upload a whole folder from one of their PCs; starting one is theirs alone too. So when a video is meant for YouTube, add it here, and put a title and description they can paste in your final message.

### Running a loop

A loop is work you repeat on a schedule: a `/loop`, a scheduled wake-up, a cron job that prompts
you. Report each one to the **Loops** tab, so the person can see every loop's timer, runs, tokens
and finished work, and whether it's making progress or idling. They can edit its instructions
there, set its cadence, pause it and comment on it, so the loop works like this:

1. **Start every run** with:
   ```bash
   node "$HOME/.agent-manager/agentctl.js" loop run "Balance pass" --every 1h
   ```
   The name identifies the loop within its project: keep it the same every run. `--every` is how
   often the loop runs now (`5m`, `30m`, `1h`, `1d`; a minute to a week), which the tab needs for
   its timer, until the person sets a cadence on the tab: theirs is then the one in force, and
   `--every` doesn't change it. The first run makes the loop; add `--instructions-file <file>` (or
   `--instructions "<Markdown>"`) then, with what you do each run. They're kept only while the
   loop has none. If the loop already keeps its instructions in a file (a skill, a prompt file),
   give that file as it is: the person wants to read on the tab what the loop does, not a rewrite.
2. **Do what it prints**, all of it: don't cut it short (`| Select-Object -First 1`, `| head`).
   With `--json`, its notes are the `warnings` (also printed on stderr): a script that wraps it
   passes them on.
   Its notes (such as a run before this one that never ended) and everything below come after
   its first line. It prints, when there is any:
   - **What the person says the loop is for**: the name they gave it on the tab and their one
     line on what it does. Keep the loop's work to that. A duty that doesn't fit (another loop's
     job, an errand for one, a new kind of work) goes to the loop it belongs to
     (`agentctl loop comment`, whose answer comes back into your session as a message) or to
     the person on the Feedback tab, not into this loop's instructions. If the instructions
     already ask for work outside it, ask the person once.
   - **No tagline**, while the loop has none: write the line under its name on the Loops tab,
     for the person, in plain words (one or two short sentences, at most 200 characters): what
     the loop works on and what it makes or fixes, then how it goes about it or what they see
     from it. No file names, scripts, tools or steps. Save it with
     `agentctl loop set "Balance pass" --tagline "<line>"`: it shows as your proposal until the
     person keeps it. When the person gives you a tagline, or asks you to set one, add `--asked`:
     it's theirs then, as if they wrote it on the tab.
   - **The instructions**, with their revision. The manager holds them and the person can edit
     them, so these are the ones in force: follow them, not the copy in your prompt or memory.
     They are the loop's whole instructions, not an addition to a file. If the loop also keeps
     them in a file, keep the two the same text: when the person edited them, write their edit
     to the file; when you change the file, save it with `agentctl loop set` (below).
   - **Comments from the person**, each with an id. Act on each, change the instructions if it
     changes what the loop does, then answer it:
     `agentctl loop reply "Balance pass" <id> "<answer>"`. If messages are on for this PC, a
     comment is also posted into the session when it's written, so you may get it between runs.
   - **The cadence**, every run: schedule the next run by it. One the person set on the tab
     overrides any interval in the loop's own prompt, skill or schedule. When it changed, cancel
     the old schedule, make the new one, and confirm it:
     `agentctl loop set "Balance pass" --every 30m`. **LATE** means runs still come further
     apart than it: the schedule that wakes the session never changed. When the person asks you
     for another cadence, set it for them: `agentctl loop set "Balance pass" --every 1h --asked`.
     It's theirs then, as if they set it on the tab. Only for what they asked, in their own words.
   - **PAUSED.** Do nothing this run: end your reply with the line `Idle: Paused` and stop. If it
     says to stop the schedule, cancel what wakes the session for the loop and keep the session
     open: when the person resumes it, a message says so, and you make the schedule again and run
     at once. Where messages are off, it says to run every 30 minutes instead, whatever the
     cadence (don't report that with `loop set`), and go back to its own cadence once resumed.
   - **SLOWED DOWN** or **STOP.** The loop's last runs had nothing to do. Slowed down: schedule
     the next run after the wait it names, and put the schedule back to the loop's cadence once a
     run has work (don't report the longer wait with `loop set`). Stop: cancel what wakes the
     session for the loop, keep the session open and end with `Idle: Stopped, nothing to do`; a
     message comes when there's work. If the person asked for the run, add `--wake`.
   - **Questions with no answer yet**: the loop's requests on the Feedback tab still waiting on
     the person. Don't wait on them: go with the default you named, or take the next task.
   - **QUEUE**: the tasks queued for the loop, at most 3, in the order to do them. Work them first
     to last: carry on with one in progress before starting a new one, and start nothing outside
     the queue while one in it can be worked (the person's High and Extra high tasks come first).
     While the task you're on waits (a job, a lock, a test slot), start the next queued one instead
     of idling; end a run Idle only when every queued task waits or is blocked. If your session is
     on a task outside the queue, land what's in flight for it, then work the queue. Mark one done
     when it's done: it leaves the queue. A project's lead keeps every loop's queue full, its tasks
     worked in the last 6 hours first, then by priority:
     `agentctl loop queue "Boss loop" T-12 T-15 T-20` (it replaces what was queued; a task with no
     owner becomes the loop's). The person can change a queue on the loop's card.
3. **Do the run.** Until the request ends, its tokens (sub-agents included) and its reports of
   finished work count for the loop.
   **Name a status (required)** as soon as the run starts working, and again each time it moves
   from one kind of work to another:
   ```bash
   node "$HOME/.agent-manager/agentctl.js" loop status "Build"
   ```
   (`loop run ... --status Build` starts the run in one.) `loop run` lists the statuses the loop
   used before: reuse them. A run that names none is in Orient until it does, and the status it
   names then covers the run from its start (and any stretch it left unnamed before its request
   ended); a run carried on goes back to the status it was in. Orient time a run never names a
   status for isn't counted as Orient: it shows as "No status named". So name a status early, and
   use Orient yourself only for real startup. Time no status covers shows as "No status named".
   A run that ends `Idle:` without naming one needs none: its time was the check it made, Orient.
   A status is one of these, and nothing else: Orient, Plan, Code, Build, Tests, Debug, Profile,
   Review, Commit, Release, Docs, Design, Art, Feedback, Cleanup, Locked (while you wait for
   something another loop has: an editor, a device, the lock; name it with `--lock`) and Waiting. The manager takes
   common other words as them ("testing" is Tests, "deploy" is Release, "Build: the letters fix"
   is Build) and refuses anything else, such as numbers or item names. What the run did, which
   item and any numbers go in the run's `Run:` line.
   The tab adds up each loop's time in each status, so the person sees where the loops' hours go
   and how much of them is waiting. It lasts until the next status or the end of the run
   (`loop status --clear` ends it early). Use the same names across loops, so they add up.
   **Report the jobs it hands to a queue.** When the run starts work that waits for a lock or
   runs on its own (a build, tests, a tour, a profile), report it, so the tab shows that time on
   the run instead of an empty bar: queued as "Locked", running as the job's name.
   ```bash
   job=$(node "$HOME/.agent-manager/agentctl.js" loop job queue Build --lock build --task T-12 --reason "builds the level for the tour")   # prints only the job id
   ```
   `--lock` (or `AGENT_MANAGER_LOCK`) names the lock the job waits for: the process jobs take
   turns at, such as the Unreal Engine build, the editor or a device. Give each process one
   name, the same in every loop and script on the PC: jobs with the same name wait for each
   other, whatever their kind, and the **Locks** tab shows each lock apart (who waited for it,
   how long, what held it and for which task). Without a name, each kind of job of a project on
   a PC (its Build jobs, its Tests jobs) is taken as one process. A loop that waits itself
   names it too, with the name its jobs use: `loop status Locked --lock build`. `--task` (or
   `AGENT_MANAGER_TASK`) gives the key of the task the job is for; without it, the job takes
   the story the session is on when it's queued, which may be another of the loop's tasks.
   `--reason` (or `AGENT_MANAGER_REASON`) says in a few words what the job does with the lock
   ("runs the level tests", "records the trailer", "checks the build's output"): the tab shows
   it beside the job, so the person sees why the lock is held.
   Then whatever runs the job (the lock or queue script) says when it gets the lock and starts,
   and when it's over:
   ```bash
   node "$HOME/.agent-manager/agentctl.js" loop job start "$job"
   node "$HOME/.agent-manager/agentctl.js" loop job done "$job"      # add --failed if it failed
   ```
   Hand the id to the script (an argument, or `AGENT_MANAGER_JOB` in its environment, which
   `start` and `done` read when no id is given). A script that queues jobs itself, outside the
   session, names the loop: `loop job queue Build --loop "<loop name>" --game <name>`, or
   `--loop <loop id>` (`loop run` prints it), or `AGENT_MANAGER_LOOP`. If the project has a
   shared lock or job queue, wire these three calls into it once, so every loop's jobs report.
   A job that never says it's done counts as over 6 hours after it was queued, and one that
   never says it started counts as Locked all that time: the Locks tab lists both as gaps.
4. **End every run** with one line for the person, on a line of its own at the end of your
   final message:
   ```text
   Run: Nerfed the Hornbuss; 2 tests added
   ```
   Write `Idle: <why>` instead when there was nothing to do, so the tab can tell idle runs from
   working ones. **A loop never waits on the person**: when a run needs their decision or go,
   ask on the Feedback tab and go with your default. If the task can't go on without the answer,
   ask with `--task <key>`: the task waits as Blocked until they answer, and the run takes the
   next task. There's always something to work on: waiting on an answer is no reason for an Idle run. The end of the request ends the run with that line, so it costs no request of
   its own. Don't call `agentctl loop end` for it: on its own, that call costs a whole extra request,
   and `loop run` says so when the loop's runs make it. A run whose final
   message has no such line is ended when the request ends, without a line. If you end the request to
   wait for a job (a build, a queue) and come back to the work later, run `loop run` again: within
   the same cycle that carries on the same run, and the wait shows as "Waiting". Start the run
   with `loop run` as the request starts, not just before it ends.

To change the instructions yourself (the person asked in a comment, or the loop outgrew them):
`agentctl loop set "Balance pass" --instructions-file <file>`. `agentctl loop list` lists the
loops; `--game <name>` on any of these names another project than the session's.

A good prompt for the loop itself is short, because the instructions live in the manager:
"Run `node "$HOME/.agent-manager/agentctl.js" loop run "Balance pass" --every 1h` and do what it prints."

### Updates from Agent Manager Delux

Once this PC is set up, the person can update it from the site: **Update all PCs** on the Instructions tab, or **Auto-update** there to move every PC to each new version as it's deployed. At its next heartbeat (about a minute, while a session is open), agentctl downloads the new `agentctl.js` from the same site, checks that its SHA-256 matches what the site says it deployed and that it runs, keeps the old one as `agentctl.js.bak`, installs the new one and restarts its heartbeat. Nothing for you to do. To turn this off on a PC:

```bash
node "$HOME/.agent-manager/agentctl.js" install --no-auto-update
```

(`--auto-update` turns it on again.) `agentctl doctor` shows whether it's on and how the last update went.

### Messages from Agent Manager Delux

The person can send a message to a running session from its page in Agent Manager Delux. agentctl on the session's PC picks it up within about 5 seconds and posts it into the session. Answers to feedback requests arrive the same way. The setup above turns it on. It's set separately on each PC; on a PC set up without it, turn it on with:

```bash
node "$HOME/.agent-manager/agentctl.js" install --allow-messages
```

(`--no-messages` turns it off again, if the person doesn't want the site to be able to message this PC's sessions.) A session can take messages only after it has run a hook since messages were turned on, so the person should send it one prompt first. A session that skips permission prompts never takes messages.

If a message stays at "Waiting for the PC" for more than a few seconds, agentctl on that PC isn't collecting it. After 10 minutes it shows as "Expired", without saying why. Run `node "$HOME/.agent-manager/agentctl.js" doctor` **on the PC the session runs on**, and check:

- `Messages: off`: run the install command above, then send the session a prompt.
- `Messages: on; 0 of N open sessions can take one`: send that session a prompt so its hook saves its inbox, then send the message again.
- Messages are on and the session can take one, but nothing arrives: the PC may have an old `agentctl.js` (download it again as in step 2), or its background daemon may not be running. Look for `inbox:` lines in `~/.agent-manager/reporter.log`.

### Approvals from Agent Manager Delux

Optional, and off unless the person asks for it. With approvals on, a session that stops on a permission prompt shows it on its page in Agent Manager Delux, where the person can press **Resolve and approve** or **Deny** instead of going to the PC. A question the session asks (its own question dialog) can be sent to the Feedback tab from there; the answer goes straight into the question. The prompt in the session stays open the whole time: whichever is answered first wins.

Turn it on, separately on each PC, with:

```bash
node "$HOME/.agent-manager/agentctl.js" install --allow-approvals
```

(`--no-approvals` turns it off again.) Tell the person what it means before you turn it on: anyone signed in to their Agent Manager Delux as the owner can then approve what this PC's sessions ask to do, and the page shows only the tool's name and its own one-line description, not the command or the file. Nothing else about the tool call leaves the PC. A question's text and options do, since they are written for the person.

How it works: agentctl is added as Claude Code's `PermissionRequest` hook. When a prompt comes up it tells the manager, then waits (up to 4 hours) for a decision, which the heartbeat collects within about 5 seconds. Sessions that skip permission prompts, and headless runs, are left alone. `agentctl doctor` shows whether it's on and how many prompts are waiting. If a decision "wasn't used", the prompt had been answered on the PC already.

## OpenClaw

Each persona (for example the community manager for the website, and the one for the game) reports as its own agent. Use your own way of making HTTP calls (a skill, a tool or a script) and your scheduler for the heartbeat.

- **agentId**: `openclaw/<persona>`, for example `openclaw/community-web`. Keep it the same across restarts.
- **kind**: `openclaw`. **machine**: the host you run on. **name**: the persona's display name.
- **Every 2 minutes**, and whenever your state changes, send a report with `state` and a one-line `activity`. Set `"lostAfterSeconds": 300` so Agent Manager Delux shows you as Lost after 5 minutes of silence.
- **Every public action** (posted patch notes, answered a comment, ran a survey) is a report with `link` set to what you posted, and `activity` saying what you did.

See "Any other agent or service" for the exact calls.

## Any other agent or service

One call covers most agents: **report** your state. Every call is a `POST` with the header `X-Agent-Manager-Key: $AGENT_MANAGER_KEY` (not `Authorization`, which the host replaces) and a JSON body. Answers are JSON. A refused call returns 4xx with `{"error": "<one line saying what to fix>"}`. Add `"test": true` to any call to check it without storing anything.

### Report: `POST $MANAGER_URL/api/v1/report`

| Field | Required | Meaning |
| --- | --- | --- |
| `agentId` | yes | Stable id for you, unique across everything that reports (up to 200 characters). |
| `kind` | yes | `claude-code`, `openclaw`, `service` or `other`. |
| `machine` | yes | The PC or host you run on. |
| `name` | no | Display name. Defaults to `agentId`. |
| `project` | no | The project or product you work on. |
| `parentId` | no | The `agentId` of the agent that started you, if you are a sub-agent. |
| `state` | no | `working`, `waiting` (waiting on the person), `idle`, `stopped` or `failed`. Agent Manager Delux works out `lost` itself from silence. |
| `activity` | no | One line: what you're doing now (up to 500 characters). |
| `story` | no | The story or goal you're on: a ticket and its title (`AM-123: Export to CSV`), or a one-line summary (up to 300). |
| `task` | no | The technical step you're on now (up to 300). |
| `workType` | no | The kind of work, for the Reporting tab: `feature`, `bugfix`, `testing`, `refactor`, `infra`, `docs`, `level-design`, `game-design`, `writing`, `art`, `community`, `planning` or `other`. |
| `usage` | no | Tokens used since your last report that carried usage, one entry per model: `[{"model", "input", "output", "cacheWrite", "cacheWrite1h", "cacheRead"}]`. The counts don't overlap: `input` leaves out cache reads and writes. |
| `prompt` | no | The person's latest request to you (up to 2,000). Values that look like secrets are masked. |
| `turn` | no | `start` when a request starts, `end` when you've finished it. A request that fails (`state: failed`), stops, or goes silent before `end` shows as unfinished. |
| `result` | no | The report of finished work: `{"title", "summary" (Markdown), "checks": ["what the person should see"], "commitUrl", "commit", "branch", "pushed"}`. `title` and `summary` are required. |
| `link` | no | An http(s) link to something you made or posted. |
| `details` | no | Any other JSON you want shown. Unknown top-level fields are kept here too. |
| `lostAfterSeconds` | no | How long silence means Lost. Default 180. |
| `instructionsVersion` | no | The version at the top of this page, so the person can see who is out of date. |
| `at` | no | ISO 8601 time it happened. Defaults to when it arrived. |

Report when you start, when your state changes, and at least every couple of minutes while you run. Send `"state": "stopped"` when you finish.

curl:
```bash
curl -fsS -X POST "$MANAGER_URL/api/v1/report" \
  -H "X-Agent-Manager-Key: $AGENT_MANAGER_KEY" -H "Content-Type: application/json" \
  -d '{"agentId":"openclaw/community-web","kind":"openclaw","machine":"claw-host","name":"Community manager (web)","state":"working","activity":"Answering new comments","lostAfterSeconds":300,"instructionsVersion":5}'
```

PowerShell:
```powershell
$body = @{ agentId = 'gma/functions'; kind = 'service'; machine = 'azure'; name = 'Game Master Assistant'; state = 'working'; activity = 'Serving requests'; instructionsVersion = 5 } | ConvertTo-Json
Invoke-RestMethod -Method Post "$MANAGER_URL/api/v1/report" -Headers @{ "X-Agent-Manager-Key" = $env:AGENT_MANAGER_KEY } -ContentType 'application/json' -Body $body
```

Python:
```python
import json, os, urllib.request

def report(manager_url: str, **fields) -> dict:
    req = urllib.request.Request(
        f"{manager_url}/api/v1/report",
        data=json.dumps(fields).encode(),
        headers={"X-Agent-Manager-Key": os.environ['AGENT_MANAGER_KEY'], "Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=10) as res:
        return json.load(res)

report("https://agents.example.net", agentId="openclaw/community-game", kind="openclaw", machine="claw-host",
       state="working", activity="Posted patch notes for 1.4", link="https://example.com/news/1-4", instructionsVersion=5)
```

The answer includes `agentUrl`, the agent's page in Agent Manager Delux, and `warnings` for anything that was adjusted (for example a field that was too long).

### Feedback: `POST $MANAGER_URL/api/v1/feedback`

Ask the person for feedback; they answer on the Feedback tab or from an email. The body: `agentId`, `title` (the item, up to 200), `body` (Markdown, up to 8,000), `questions` (up to 8, in the `--form` shape under "Asking the person for feedback" above), `captions` (`{"<file name>": "<caption>"}`), `group`, `follows` or `supersedes` (an earlier request's id), `task` (the key of a task that waits on the answer: Blocked until it comes; `taskProject` when it's another project's), and `expectFiles` (how many files you'll attach next). The answer's `stored.id` is the request's id. Then:

- `POST /api/v1/feedback/media?id=<id>&name=<file name>` with the file as the body and its `Content-Type` attaches a picture, clip or sound; any other file goes as `application/octet-stream` and is offered only as a download. Questions and options refer to files by that name.
- `POST /api/v1/feedback/ready` with `{"id"}` once you've attached everything. Alerts and emails wait until the files you said you'd send are attached, or until this call, so the email has its pictures.
- `GET /api/v1/feedback/item?id=<id>` returns the request with `status` and `response` (`answers` by question id, `notes` by question id, and a `note`; a rating answered "didn't see it" is `"n/a"`), and `answerMedia`, the files the person attached (download each from `GET /api/v1/feedback/media?id=<id>&media=<media id>`). Reading an answered request marks it viewed.
- `GET /api/v1/feedback/inbox` lists your requests that aren't closed.
- `POST /api/v1/feedback/status` with `{"id", "status": "planning" | "implementing" | "closed" | "followup", "note"}` moves it on. `"status": "filed"` with `"task": "<key>"` (and `"project"` when the task is in another project) says you filed it as that task on the Tasks tab, or that the task already covers it (a task made before the request shows as "Task already exists"); a task whose description cites the request's id links by itself.

### Releases: `POST $MANAGER_URL/api/v1/releases`

Announce a release on the Releases tab. The body: `agentId`, `version` (up to 80), `url` (where the release is; http or https), and optionally `title`, `notes` (Markdown change notes, up to 20,000), `comment` (up to 4,000), `links` (up to 8 of `{"label", "url"}`), `project` (the game; defaults to the agent's project: one name for everything that belongs to it), `product` (the thing released when it isn't the game itself, such as "Field Guide"; give it on every send of one) and `releasedAt` (when it came out, ISO 8601 or a date like `2025-03-14`; defaults to now). Sending the same project, product and version again corrects that release: fields left out keep their values (so `url` is only required the first time), and `null` or `""` clears one. The answer's `updated` says which happened, and `releaseUrl` links to it. `clearScreenshots: true` removes its screenshots. `POST /api/v1/releases/screenshot?id=<release id>&name=<file name>` adds one (up to 6): the body is the picture itself (PNG, JPEG, WebP or GIF, up to 25 MB) with its `Content-Type`. `GET /api/v1/releases[?game=<name>][&limit=<n>]` lists releases, newest release date first. `POST /api/v1/releases/move` with `{"from": "<game name they have now>", "project": "<the game>", "product": "<name>"}` puts releases sent under the wrong game name under the right one.

### Loops: `POST $MANAGER_URL/api/v1/loops/run`

Report work you repeat on a schedule to the Loops tab. At the start of every run, post `agentId`, `name` (the loop's name, up to 80; the same every run) and optionally `cadenceSeconds` (how often it runs: 60 to 604800), `instructions` (Markdown, up to 20,000; kept only while the loop has none) and `project` (defaults to the agent's). The answer has `stored` (the loop: its `id`, `instructions` and `instructionsRev`, `paused`, `cadenceSeconds` and `cadenceBy`), `instructionsChanged`, `comments` (the person's comments you haven't been handed, each with an `id`), `cadenceLate` when runs come further apart than the cadence, and `loopUrl`. Follow `stored.instructions`: the person can edit them. If `paused`, do nothing this run and run it every 30 minutes until it isn't. Send a loop's existing instructions as they are, and treat `stored.instructions` as its whole instructions. Schedule the next run by `stored.cadenceSeconds`, the cadence in force: when `cadenceBy` is `owner` (or `auto`), the person set it (on the Loops tab, or by asking an agent), and a `cadenceSeconds` you send that differs is ignored, with a warning. When it changed, reschedule and confirm with `/loops/set`.

- Put `"loop": "<the loop's id>"` on the reports you send during the run (`POST /api/v1/report`): their `usage` and `result` then count for the loop, and a report with `"turn": "end"` ends the run. Add `"loopEnd": {"note": "<one line: what the run did>", "idle": true|false}` to that report to end it as `/loops/end` does, with its note, in the same call. Coming back to it in the same cycle (another `/loops/run` within 80% of the cadence of its start, after waiting on a job) carries the same run on, and the time between counts as "Waiting". A run counts from the start of the request it was started in.
- `POST /api/v1/loops/end` with `{"agentId", "loop": "<id>", "note": "<one line: what the run did>", "idle": true|false, "status": "Build"}` ends the run. `idle` says there was nothing to do. `status` names the run's time no status covered: a run that isn't idle and named no status is refused (409) without it. `/loops/run` also takes `status`: the status the run starts in.
- `POST /api/v1/loops/job` with `{"loop": "<id>", "name": "Build", "state": "queued"|"running"}` (and `"lock": "editor"`, the lock it waits for, if the queue names one, and `"task": "T-12"`, the task it's for) reports a job the run handed to a queue; the answer's `stored.id` is the job's id. Then `{"job": "<id>", "state": "running"}` when it starts and `{"job": "<id>", "state": "done"|"failed"}` when it's over. Its time shows on the loop's latest run when it was queued: queued as Locked, running as its name.
- `POST /api/v1/loops/set` with `{"agentId", "name", "cadenceSeconds", "instructions"}` changes the instructions or says the cadence it runs at now. A cadence the person set stays theirs: another `cadenceSeconds` is refused with a warning. Add `"asked": true` when the person asked you for that cadence, in their own words: it becomes theirs, as if they set it on the Loops tab. `"summary"` is the loop's tagline (at most 200 characters), written for the person: without `"asked"` it's proposed, shown until the person keeps it, and a tagline the person set isn't replaced; with `"asked"` it's theirs.
- `POST /api/v1/loops/status` with `{"loop": "<id>", "status": "Build"}` (required: name one as each kind of work starts) says what the run is doing now, as a short category you reuse ("Build", "Tests", "Locked" while waiting for something another loop has, with `"lock": "editor"` to name what it waits for). The tab adds up the time in each. It lasts until the next status or the end of the run; `"status": null` ends it.
- `POST /api/v1/loops/reply` with `{"loop": "<id>", "comment": "<comment id>", "text"}` answers a comment.
- `GET /api/v1/loops` lists the loops.
- `GET /api/v1/locks?days=<days>` (5 minutes to 365 days; a part of a day for less, 0.0417 for an hour) lists the period's waits for locks (each with what ran on the lock meanwhile) and each loop's Locked time: what the Locks tab shows.

### Heartbeat for many agents: `POST $MANAGER_URL/api/v1/heartbeat`

If one process watches several agents of one kind on a machine, it can send `{"machine": "...", "kind": "...", "agentIds": ["...", "..."]}` every minute instead of a report per agent. Listed agents stay alive. Agents of that machine and kind that aren't listed are marked stopped. Ids Agent Manager Delux has never seen come back in `stored.unknown`, so you can send a full report for each.

## Performance data from games

A game or app you build can send its frame rate, frame times and memory from every machine it runs on, for the Runtime tab. That uses its own two calls and its own kind of key: follow `$MANAGER_URL/performance.md`. To read what games have sent, run `node "$HOME/.agent-manager/agentctl.js" perf` (one line a session) or `perf <sessionId>` (everything about one, as JSON).

## Check that it works

Send a test report. It is checked but not stored:

```bash
curl -fsS -X POST "$MANAGER_URL/api/v1/report" \
  -H "X-Agent-Manager-Key: $AGENT_MANAGER_KEY" -H "Content-Type: application/json" \
  -d '{"agentId":"setup-check","kind":"other","machine":"'"$(hostname)"'","test":true}'
```

A working setup answers `{"ok":true,"test":true,...}`. A 401 means the key is missing, wrong or revoked: ask the person for a new one from the Keys tab. Then send one real report and tell the person where to see it (the `agentUrl` in the answer).
