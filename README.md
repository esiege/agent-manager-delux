<p align="center">
  <img src="web/src/assets/logo.svg" alt="Agent Manager Delux" width="440">
</p>

<p align="center">
  <b>A self-hosted dashboard for the AI agents you run.</b><br>
  One centralized page for every Claude Code session on every PC:<br>
  who's working, who's waiting on you, and what each one finished for you to check.
</p>

<p align="center">
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-2563eb"></a>
  <img alt="Claude Code" src="https://img.shields.io/badge/Claude%20Code-hooks-d97757?logo=anthropic&logoColor=white">
  <img alt="Azure Static Web Apps" src="https://img.shields.io/badge/Azure-Static%20Web%20Apps-0078d4?logo=microsoftazure&logoColor=white">
  <img alt="React and Mantine" src="https://img.shields.io/badge/React-Mantine-339af0?logo=react&logoColor=white">
  <img alt="Node, no dependencies" src="https://img.shields.io/badge/reporter-zero%20deps-333?logo=nodedotjs&logoColor=white">
</p>

<p align="center">
  <a href="#get-started">Get started</a> ·
  <a href="#what-you-get">Features</a> ·
  <a href="#a-tour-of-the-tabs">Tour</a> ·
  <a href="#how-it-works">How it works</a> ·
  <a href="#how-keys-work">Keys</a> ·
  <a href="#deploy-to-azure">Deploy</a> ·
  <a href="#connect-a-pc">Connect a PC</a>
</p>

## Get started

### Two steps. That's all it takes!

Set up your site, then connect your PC. From then on, Agent Manager Delux recognizes **every project you work on with Claude Code on that PC**, including ones you start later. There's nothing to set up per project.

<div><a href="https://github.com/esiege/agent-manager-delux/blob/main/deploy.md"><picture><source media="(prefers-color-scheme: light)" srcset="https://github.com/esiege/agent-manager-delux/raw/main/Docs/assets/step1-lead-light.svg"><img src="https://github.com/esiege/agent-manager-delux/raw/main/Docs/assets/step1-lead-dark.svg" alt="Step 1: set up Agent Manager Delux with a prompt. Your agent will clone the repo and set up hosting." width="900" align="top"></picture></a></div><div><picture><source media="(prefers-color-scheme: light)" srcset="https://github.com/esiege/agent-manager-delux/raw/main/Docs/assets/step1-mode-cloud-on-light.svg"><img src="https://github.com/esiege/agent-manager-delux/raw/main/Docs/assets/step1-mode-cloud-on-dark.svg" alt="Cloud: works with every PC, and from your phone. Recommended. (selected)" width="50%" align="top"></picture><a href="https://github.com/esiege/agent-manager-delux/tree/this-pc#get-started"><picture><source media="(prefers-color-scheme: light)" srcset="https://github.com/esiege/agent-manager-delux/raw/main/Docs/assets/step1-mode-this-pc-off-light.svg"><img src="https://github.com/esiege/agent-manager-delux/raw/main/Docs/assets/step1-mode-this-pc-off-dark.svg" alt="Your PC: only reachable from your PC. Free." width="50%" align="top"></picture></a></div><div><pre lang="text"><code><sup><sup><picture><source media="(prefers-color-scheme: light)" srcset="https://github.com/esiege/agent-manager-delux/raw/main/Docs/assets/promptbox-cloud-light.svg"><img src="https://github.com/esiege/agent-manager-delux/raw/main/Docs/assets/promptbox-cloud-dark.svg" alt="Read https://raw.githubusercontent.com/esiege/agent-manager-delux/main/deploy.md and deploy my own Agent Manager Delux to Azure from this folder." width="762" align="top"></picture></sup></sup><rp>Read https://raw.githubusercontent.com/esiege/agent-manager-delux/main/deploy.md
and deploy my own Agent Manager Delux to Azure from this folder.</rp></code></pre></div>

<a href="https://azure.microsoft.com/free"><picture><source media="(prefers-color-scheme: light)" srcset="Docs/assets/note-azure-light.svg"><img src="Docs/assets/note-azure-dark.svg" alt="You need an Azure account (free to open). Usually a few cents a month to run. Opens the Azure sign-up page." width="900"></picture></a>

<div><a href="https://github.com/esiege/agent-manager-delux/blob/main/web/public/instructions.md"><picture><source media="(prefers-color-scheme: light)" srcset="https://github.com/esiege/agent-manager-delux/raw/main/Docs/assets/step2-your-project-cloud-light.svg"><img src="https://github.com/esiege/agent-manager-delux/raw/main/Docs/assets/step2-your-project-cloud-dark.svg" alt="Step 2: Connect your project. Send this to Claude Code on each PC, with your site's address." width="900" align="top"></picture></a></div><div><pre lang="text"><code><sup><sup><picture><source media="(prefers-color-scheme: light)" srcset="https://github.com/esiege/agent-manager-delux/raw/main/Docs/assets/promptbox-connect-cloud-light.svg"><img src="https://github.com/esiege/agent-manager-delux/raw/main/Docs/assets/promptbox-connect-cloud-dark.svg" alt="Read https://&lt;your-site&gt;/instructions.md and set yourself up to report to Agent Manager Delux." width="762" align="top"></picture></sup></sup><rp>Read https://&lt;your-site&gt;/instructions.md
and set yourself up to report to Agent Manager Delux.</rp></code></pre></div>

<picture><source media="(prefers-color-scheme: light)" srcset="Docs/assets/note-key-light.svg"><img src="Docs/assets/note-key-dark.svg" alt="You'll need a machine key. Your agent will have you generate one to authenticate requests." width="900"></picture>

## Why use Agent Manager Delux?

Multiple agents, across multiple PCs, across multiple sessions: you lose track of them. You find out a session was waiting for approval an hour after it asked, or you can't remember which one fixed what. Agent Manager Delux gives you one centralized page for all of them, never more than a few seconds behind.

It also gives your agents a way to ask you things without stopping. When one wants your view (a design pick, "does this look right?", a sound check), it puts the question on the Feedback tab with its screenshots or clip and a few choices, then carries on with its default. You answer when you get to it, from your desk or your phone, and watch it go from planning to done. What they ship lands on Releases with change notes, versioned and released on the cadence you set, and your playtest notes go back to the agent that shipped it.

And you can see where it all went. Reporting splits the hours and tokens by kind of work, project, day and model, and against your plan's allowance. Loops shows the work your agents repeat on a schedule and the tokens each run used, and your phone buzzes when an agent finishes, gets stuck or needs you.

## What you get

- **Live status.** Every session on every PC: working, waiting on you, idle, or stopped. Closed windows are noticed within a minute.
- **What each one is doing.** The story it's working on, its current step, and your latest prompt to it.
- **Finished work, with what to check.** When an agent finishes, it reports what it did in a few bullets, a list of things for you to check, and a link to the commit.
- **Reporting.** Work sorted by type (features, bug fixes, docs and so on), with the tokens each kind of work used, and what uses each PC's memory, down to each Claude Code session.
- **Tasks.** Each project's backlog as a board, with effort points, priorities and metrics. Related tasks are linked, so an agent takes them together and ships them in one build. A task can depend on others, and loops leave it until those are done.
- **Loops.** Work your agents repeat on a schedule. A lead loop hands the tasks out and keeps each loop's queue of next tasks full.
- **Reviews.** Press Review on a loop, a lock or a project's tasks, and a fresh, read-only session says what to change, the most worth doing first. Once a loop's or a lock's changes are in, you see the numbers before and after.
- **Locks.** Which loops wait for the same build, test run or editor, and whose jobs hold the others up.
- **Chat.** Ask a project's agent anything, and get an answer that links the tasks and loops it names. Ask for a change to a loop's instructions or a task, and apply it with a click.
- **More than one Claude plan.** Loops move to your next plan when one reaches its cap, and back once it has room.
- **New Claude models.** A notice when one comes out: which PCs are ready for it, a button that updates Claude Code on the rest, and one that moves your loops over.
- **Artifacts.** Every Claude artifact your agents published, by project, with who made it and the releases and feedback requests that link to it. Comment on one, and the comment becomes a task to update it.
- **Assets.** Music, sound effects, pictures and videos for your game, in categories you name. Play music in the bar at the bottom, open videos and pictures full size, keep a feedback clip for good with one click, upload a video to any of your YouTube channels from its right-click menu (or tick many at once, or send a whole folder straight from one of your PCs), and let agents fetch or add files with `agentctl assets`.
- **Tests.** Every test run your agents make, picked up by itself from their sessions: each project's latest result at a glance, then every run with what passed, what failed and its output. The Tests view lists each test your repos hold, with its code and a short description of what it checks (written by Claude when you open a file, or by an agent with `agentctl tests describe`). A script's run can be added with `agentctl tests add`.
- **Connectors.** Each project's own skills (the repo's `.claude/skills`), how often its sessions use them, and whether they're worth it: the requests that use a skill against the project's others (tokens and minutes per request, how many end in a commit, how many test runs fail). A repo with none gets a nudge to write some. **Add** a skill, plugin or MCP server in a few fields, or say what you need and Chat finds one and proposes it (Chat settings: "Add skills, plugins and MCP servers"); a project's skill goes to its repo as a task, the rest go to the PCs with their heartbeat (with messages on), and each PC's result shows. Agents and loops write skills with `agentctl connectors add skill`. The All connectors view lists every skill, plugin and MCP server your PCs have, with uses by project, PC and loop, and a Keep, Review or Retire verdict for each.
- **Bottlenecks.** Run a report when you want one: it goes through questions waiting on you, loops waiting for locks or with nothing to do, slow steps, stuck tasks, failing tests and agents stopped on a prompt, sizes each in hours and names the bottleneck. With a Claude key on the Chat tab, Claude says what to do about it.
- **Shutting down a PC.** Press Shut down a PC in Settings. Its loops finish up and stand by, and it says when it's OK. Agents can reserve a PC the same way.
- **Phone alerts** through [ntfy](https://ntfy.sh) when an agent finishes, waits on you, fails, or is cut off mid-request. You can limit them to certain projects.
- **Messages to an idle session** from its page. The setup instructions turn them on; `agentctl install --no-messages` turns them off on a PC.
- **Other agents and services** can report through the same API. Any agent sets itself up by reading the instructions page the site serves.
- **Performance data from games and apps:** frame times and memory per machine, sent with a separate key that can do nothing else. See [below](#performance-data-from-games-and-apps).

## A tour of the tabs

One panel per tab in the app's header. Click one to see its screenshots.

<details>
<summary><picture><img src="Docs/assets/tab-overview.svg" alt="Overview: What needs you, and a summary of every tab." width="880" align="top"></picture></summary>
<br>

One list of everything that needs you: questions waiting for an answer, agents that are waiting, failed, lost or cut off mid-request, crashes from the last day and PCs on an older agentctl. Below it, a card for each tab in the header, with its numbers for the last week and its latest items: who is working, open questions, releases, loops, hours and tokens, play sessions and crashes, agents, PCs to update and keys. Click a row or a card to go there.

![The Overview tab: the things that need you, then a card for each tab with its numbers and latest items.](Docs/screenshots/v2/overview/overview.png)

When a new Claude model comes out, a notice at the top says so. It lists each PC with its Claude Code version, whether it's ready for the new model, and the models it has run. One button updates Claude Code on the PCs that are behind, and another moves the loops set to the older model. Loops on the default or a family name (opus, sonnet) move by themselves as their sessions restart.

![The new-models notice on the Overview tab: three PCs, each marked Ready, with their Claude Code versions and the models they ran.](Docs/screenshots/v2/overview/new-models.png)

</details>

<details>
<summary><picture><img src="Docs/assets/tab-dashboard.svg" alt="Dashboard: One panel per agent on one screen: what it does, asks and loops." width="880" align="top"></picture></summary>
<br>

Each panel shows the agent's state and how long it has been in it, the story it's working on, its current step and your latest prompt to it. A prompt the session is stopped on, or a question it asked you on the Feedback tab, is flagged at the top of its panel. The loops it runs sit along the bottom, with what each says it's doing now, and the footer has its machine, sessions, sub-agents and the tokens it has used so far. The chips along the top count each kind (Needs you, Unfinished, Working, Idle, Lost, Done); click one to show only those.

![The Dashboard tab: a panel per agent, one with questions waiting for you, each with the loops it runs.](Docs/screenshots/v2/dashboard/dashboard.png)

On a phone:

<img src="Docs/screenshots/v2/dashboard/dashboard-mobile.png" alt="The Dashboard on a phone." width="320">

</details>

<details>
<summary><picture><img src="Docs/assets/tab-chat.svg" alt="Chat: Ask a project's agent anything, and get an answer with links." width="880" align="top"></picture></summary>
<br>

Pick a project and ask in your own words: "Where's the UI story at?", "What did the loops finish today?", "Why is T-12 blocked?" The answer comes from what the manager knows of the project (its tasks, loops, sessions and feedback requests) and from the project's own files, usually within a minute or two. The tasks, loops, sessions and requests it names show as small tags: click one to open it.

![The Chat tab: a question about whether a loop saw some screenshots, and an answer that names the tasks and loops involved as tags you can click.](Docs/screenshots/v2/chat/chat.png)

You can change how a loop works from here too. Say what you want in your own words, and the agent writes the loop's new instructions and shows what's added and taken out. Click Apply and the loop follows them from its next run. It can add and edit tasks too. A new task's card has an **Approve** button that puts it on the Tasks tab, and then turns into **Start task**, which opens a new session that works on that task, with no loop involved. A task in the queue of a loop that is running has no **Start task**: the loop is about to do it. With **Auto-approve tasks** on, by the chat box, new tasks skip the approval. Each card shows its task's status (New, In progress, Done). When a request is a lot of work it says so, with the task's effort as a numbered badge (green for 1, red for 21), and a cheaper way comes as a small card: approve it and the task switches to that plan. Both are off until you turn them on in the chat's Settings.

![A chat answer with a loop's new instructions: the lines taken out in red, the lines added in green, and a badge that says the change was applied.](Docs/screenshots/v2/chat/chat-change-loop.png)

Each question goes to one of your PCs that has a session of the project, where a fresh Claude Code session answers it, so your working agents aren't interrupted. That session can only read your files. Ask a follow-up in the same chat and it keeps the thread. The sparkle button beside a chat has Claude read all of it and give it a short name. Each project keeps its latest 20 chats. That PC needs messages turned on.

</details>

<details>
<summary><picture><img src="Docs/assets/tab-tasks.svg" alt="Tasks: Each project's backlog as a board your agents and you both move." width="880" align="top"></picture></summary>
<br>

Each project's backlog as a board: New, In progress and Done, kept in the manager instead of task files in folders. Agents add and move tasks with `agentctl tasks`, and you can too: drag a card to another column, or add one with New task. A tile per project shows how far its backlog has got, and a session working on a task shows on that task's card. Each task has a priority and effort points, from 1 (tiny) to 13 (too big: split it), which agents estimate and you can change. Search, or filter the board by loop, status, sprint or period.

![The Tasks tab: a tile per project, then one project's board with its New, In progress and Done columns.](Docs/screenshots/v2/tasks/tasks.png)

Open a task to see what was asked, what done looks like, its notes and pictures, every commit that names it, and its history. You can change its status, priority or effort there, or write a comment to the agent working on it.

Related tasks groups work that belongs together. Link tasks that touch the same code or system, and an agent that starts one takes the open others along, so they ship in one build. Agents link them too: adding a task names the open ones that look like it.

A task can also depend on others: pick them on its page or when you add it. It shows what it waits for, and loops work on other tasks until those are done.

![One task opened: what was asked, what done looks like, a picture, its commits, and its priority, effort, loop and related tasks at the side.](Docs/screenshots/v2/tasks/task-open.png)

Metrics shows what got done in the period you pick, in points or in tasks: points closed per day by each loop, then each loop's points per hour of runs, run time and tokens per point. Model and effort sets the tasks done at each level (Opus at max next to Opus at medium, say) side by side: how many were reopened or corrected, and the agent time and tokens per point. Every task keeps the models and efforts it was worked at: Recently done and the task's page show them as Ran at, and `agentctl tasks list --json` gives them (`engines`) for an analysis of your own. For a fair comparison, a loop can alternate two efforts by day on its normal queue: turn it on under Model and effort on its card.

![Tasks metrics over 30 days: points done, added and open, points closed per day by loop, and a table of the loops.](Docs/screenshots/v2/tasks/task-metrics.png)

Comments and reviews, at the top of a project's board, has a fresh, read-only session go through the whole backlog: is the work heading the right way, what's slow or blocked, did recent work really land, which tasks are stale or duplicates, which belong together, and what to do next. Do it asks an agent to act on a suggestion, and Link them links the related tasks it found in one click.

![A review of a project's tasks: its summary, then suggestions with the tasks each one is about and what was done.](Docs/screenshots/v2/tasks/task-review.png)

</details>

<details>
<summary><picture><img src="Docs/assets/tab-feedback.svg" alt="Feedback: Questions your agents want your view on, answered in place." width="880" align="top"></picture></summary>
<br>

The setup instructions tell your agents to ask here whenever they want your view, rather than guessing or stopping to ask in chat: which of two designs, whether a level feels right, how a sound lands. Each request is a short questionnaire: pick one (with the agent's recommendation already picked), pick any, a 1-to-5 rating or free text, and options can be pictures for an A/B pick. Agents attach screenshots, video clips and sounds, so you judge the real thing. They're told not to wait: each says what default it's building, keeps going, and picks up your answer when it comes (posted straight into the session, if messages are on for that PC). You can attach your own pictures, clips or sounds to an answer, and an agent with more to ask sends a follow-up round instead of a new thread. To talk one over first, press **Chat about it**: it moves to a chat, with its description, pictures and clips as the first message, and nothing runs until you write. A request that work is waiting on stays open for your answer too.

Requests waiting on you sit at the top. Once you answer, each one shows how far the agent has got: viewed, planning, implementing, done. New requests can also go to your email. Auto-close clears out many at once, for one project or all: ones older than a time you pick, this page, everything the filters show, or all of them, with a reason saved on each. Before anything closes it shows how many will go, broken down by status, game and agent.

![The Feedback tab: three requests waiting on you, one with a video clip, each with its answer choices and the agent's recommended pick.](Docs/screenshots/v2/feedback/feedback.png)

Scroll down and you answer right on the card: pick an option, give a rating, add a note under any question, or write whatever you like in the comment box. To show the agent something, paste a screenshot straight onto the card, drop files on it, or attach pictures, clips and sounds. Save keeps a half-finished answer for later (the agent doesn't see it yet), and Close (or Ctrl+Enter) sends it. Close with nothing filled in, and the agent goes ahead with its default.

In progress: your answer (a long one folds, with Show more to read all of it), and how far the agent has got with it (sent, viewed, planning, implementing), with the next step outlined.

Give a request a priority with the flag tag on its card (Low, Medium, High or Extra high), before you answer or any time after. The tasks it's filed as take it: a playtest note's task is made with it, a task the agent files it as gets it, and changing it changes the tasks still open. The agent sees it too, so a task it adds for the request gets the same priority.

</details>

<details>
<summary><picture><img src="Docs/assets/tab-releases.svg" alt="Releases: What your agents shipped, with change notes and links." width="880" align="top"></picture></summary>
<br>

The newest release of each project is marked Latest. You can add playtest notes to a release, and they go to the agent that shipped it as feedback.

![The Releases tab: the latest release of each project with its change notes.](Docs/screenshots/v2/releases/releases.png)

Collapse all folds every release to one line, so you can run down a project's whole history: version, title and date, newest first. Click one to open its notes again.

![The Releases tab with every release folded: version after version of Agent Manager Delux, with TwistedVanworld among them.](Docs/screenshots/v2/releases/releases-collapsed.png)

Release settings set when each project releases and how its version goes up. Release when you say, on a schedule (8:00 on weekdays, say), or once a number of stories are finished. Critical fixes can go out at any time as a patch. Versions are MAJOR.MINOR.PATCH: the first number is yours alone, MINOR goes up after 15 finished stories or 15 releases, whichever comes first (you can change the 15), and anything smaller is a PATCH. Agents run `agentctl release plan` before they ship, which tells them the next version and whether a release is due. You can set rules once for every project, and give any project its own.

Release instructions are Markdown files you write for each kind of release a game has: what to hide in the Steam one, what to turn on, what to add. Type them on the tab or load a file. Agents get them from the same `agentctl release plan`, and Start upload under Deploy to Steam shows them to you before a build goes up.

![Release settings for every project: the cadence, critical fixes, and the Versioning panel.](Docs/screenshots/v2/releases/release-settings.png)

**Deploy to Steam** is on each release of a game set up for Steam, and is for that release. A game on Steam can have a staging branch and a production one. Agents upload each build and set it live on staging; it shows which version is on each and, on the release staging has, what players would get. **Promote to production** makes that same build live for everyone, with no rebuild, and **Roll back** puts the one before it back. For a game that's out, Steam asks you to approve it on your phone. To set it up, run `./scripts/set-steam-key.ps1` with a Steam publisher key, then open Steam settings on the tab. Only you can promote: agents' keys can't.

A game on the Epic Games Store gets a panel too. Epic makes a build live only from its own portal, after a review, so **Release on Epic** walks you through that and then records what's live.

A Steam profile can also hold the upload itself: the depot, the PC, the package folder, and the project's own PowerShell scripts to run in order. The build is the newest finished one on that PC, named by the `build.txt` beside the package folder; the release of that version offers it within a minute or two, and any other release says it isn't packaged, and an upload only ever sends the build you saw when you started it. **Start upload** opens a window on that PC, which runs them, stops at the first failure, and lets Steam ask for your sign-in there; that sign-in is never read or kept. The panel then shows Steam's build ID. The branch has a panel of its own beside it, which says what to do in Steamworks after the first upload. Only you can start an upload; agents can start the steps before it (`agentctl steam check`). It needs no publisher key, but the PC needs messages on.

The easiest way to set up either is to ask on the Chat tab: "Set up a Steam release profile". It guides you a step at a time and proposes the profile, which is saved when you click Apply.

</details>

<details>
<summary><picture><img src="Docs/assets/tab-loops.svg" alt="Loops: Work your agents repeat on a schedule, with a timer to the next run." width="880" align="top"></picture></summary>
<br>

Each loop's card shows whether it's running or waiting, what its last run did, how long its runs take, and the effort points it finishes per hour of runs. Open one to edit its instructions, leave a comment for the agent, or see its queue, runs and finished work. Run now starts the next run without waiting for the timer, a yellow ! lists the questions the loop has for you, and Set all loops changes the cadence, model or effort of every loop at once, or pauses, resumes, reopens or restarts them all. A loop with nothing to do slows down after 3 idle runs in a row and stops after 8, until there's work for it; its options menu, or Set all loops, turns that off.

The Model button on a card sets the loop's own model, effort, fast mode and when it compacts. A running session keeps the model and effort it started with, so the button shows an orange dot while the loop's last run used something else. Save and restart waits for a quiet moment between runs. Then it ends the loop's session and reopens it with the new settings, in a console window on its PC. This needs messages turned on there.

Restart loop, in a card's options menu, closes the loop's session and starts the loop in a new one, with a new conversation: right away, or after the run that's going. Its instructions, queue, comments and history stay.

![The Loops tab for one project: where loop time goes, Dispatch folded up, and a card per loop with its timer, model and latest run.](Docs/screenshots/v2/loops/loops.png)

Dispatch, at the top of a project's loops, shows the project's lead loop and the work it hands out. The lead gives every task an owner and keeps the other loops busy. A ribbon runs from the lead to each loop, as wide as the time that loop ran in the period, coloured by what it was doing. From each loop, ribbons as wide as its tasks' effort points carry on to where those tasks stand: to do, in progress, blocked or done. Each loop shows what it's doing now and what it did before that, and one that sat idle in most of today's runs shows in orange. Click a ribbon to open its tasks on the board.

![Dispatch: a lead loop routing 2,252 points of open tasks to eleven loops, and on to where those tasks stand.](Docs/screenshots/v2/loops/loop-dispatch.png)

Each loop has a queue of its next three tasks. The lead keeps it full, tasks already being worked on first, then by priority, and the loop's runs take them in order. When one has to wait, for a build say, the run starts the next. You can reorder the queue or take a task out, and a task you add from a loop's card joins it.

![Two loop cards opened to their Queue tab, each with the three tasks its runs work next.](Docs/screenshots/v2/loops/loop-queue.png)

A loop's Runs tab: each run as a bar, coloured by what the agent was doing, with the time spent on each kind of work above. Hide idle stretches each bar to just its run.

![Two loop cards opened to their Runs tab: time by status, and a bar per run.](Docs/screenshots/v2/loops/loop-runs.png)

When a loop stops running on time, its card says so and why. The manager works it out from the loop's numbers: how many runs were missed, what its session is doing now, and how its last run ended. The counts at the top show how many loops need you.

![A stalled loop: the runs it missed, the manager's guess at why, and the loop's own answer to Ask why.](Docs/screenshots/v2/loops/loop-problems.png)

The other kinds: Agent gone, when the loop's session has ended, with Resume to start it again; Cadence not kept, when you set a new cadence and the runs keep coming at the old one; Busy elsewhere, when the session is tied up with other work; and Not reporting, when a run is still open but its session has gone on without it, so what it does isn't counted for the run. Ask why puts the question to the loop's own session, and its answer shows on the card.

![A loop whose session ended, with Resume.](Docs/screenshots/v2/loops/loop-agent-gone.png)

![A loop that was set to a new cadence and kept its old schedule.](Docs/screenshots/v2/loops/loop-cadence-not-kept.png)

When the loop runs again, the warning turns green and says what cleared it. It stays until you close it.

![A running loop whose Stalled warning cleared after it was asked why, with its answer.](Docs/screenshots/v2/loops/loop-cleared.png)

Review makes a loop better. The manager first flags what its own numbers show, such as a slow start, runs with nothing to do, or time spent waiting on another loop's lock. A fresh, read-only session in the loop's folder then explains why, from the project and the loop's latest runs, and suggests changes, the one that saves most first. Each suggestion has Do it, which asks the loop's agent to make the change, and Skip. Once a few runs have ended, each done suggestion shows its effect: run time, tokens, idle runs and finished work, before and after. While any suggestions wait on you, the Review all button at the top reads Approve all, with how many, and asks every loop to do its own at once.

![A review of the Optimize loop: the reviewer's summary, then its suggestions, each done by the loop's agent. Since then a run takes 62 seconds instead of 2 minutes and finishes more work.](Docs/screenshots/v2/loops/loop-review.png)

</details>

<details>
<summary><picture><img src="Docs/assets/tab-locks.svg" alt="Locks: Which loops wait for a lock, and whose jobs hold them up." width="880" align="top"></picture></summary>
<br>

Each time a loop waited for a lock in the period you pick, as on the Tasks tab (the last hour, 24 hours, 7, 30 or 90 days, a year, or a custom length from 5 minutes): a build or test run it queued that waited before it ran, or the loop saying it was Locked. The jobs running on the lock meanwhile share each wait, so the Bottlenecks list shows whose jobs hold the others up the most, and Held up shows how long each loop waited and behind what. Each lock has its waits listed one by one, and the jobs waiting right now are at the top.

A lock is the process jobs take turns at, such as the Unreal Engine build. What's locked lists each one: its name and what it is, the jobs holding it now, what they're doing there and the tasks they're for, and the tasks that held it most. Queue scripts name the process, the task and what the job does there with `agentctl loop job queue Build --lock "unreal build" --task T-12 --reason "builds the level for the tour"`, or you name it on the tab (give a project's Build and Tests jobs one name and they're one lock); until then, each kind of job of a project on a PC counts as one lock. The tab also lists what its numbers miss: jobs that were queued and never said they ran or ended, which the Loops tab counts as hours of Locked.

Each lock in What's locked has a Review button, which does for that lock what Review does for a loop. The manager first flags what its numbers show, such as a lock with no name, jobs that never said they started, or waits with nothing reported running. A fresh, read-only session in the folder of the project whose loops wait for it then reads the lock and queue scripts and says what holds the loops up on it and what to change first. A suggestion to give groups of jobs one name has Name them, which names them on the tab; Do it asks the project's lead loop to make the change, and its answer shows under the suggestion. Do all does every one at once. Each done suggestion then shows its effect: waiting a day, how long a wait takes and the longest one, before and after.

![The Locks tab over 7 days: time waiting, the job waiting now, what each lock is and what holds it, wait time per 6 hours, and the bottlenecks beside the loops they held up.](Docs/screenshots/v2/locks/locks.png)

![A review of the build lock: its summary and first suggestion, done by the lead loop. Since then, loops wait 12 hours a day for it instead of 20.7.](Docs/screenshots/v2/locks/lock-review.png)

</details>

<details>
<summary><picture><img src="Docs/assets/tab-subscriptions.svg" alt="Subscriptions: The Claude accounts your loops run on, and failover when one is full." width="880" align="top"></picture></summary>
<br>

When one Claude plan isn't enough, list your other accounts here. Each one shows which of your PCs it's ready on, how much of its 5-hour and weekly limits is used and when they reset, as your PCs last saw it, and its cap.

![The Subscriptions tab: two Claude plans with their use, reset times and caps, the loops on each, and use by the hour over 24 hours.](Docs/screenshots/v2/subscriptions/subscriptions.png)

There's nothing to assign: with Move loops automatically on, every loop runs on one plan, as long as it's under its cap. Use first picks which: the plan whose weekly limit resets soonest, since what's left of it is lost then (the default), or the one with the least used. At its cap, of its 5-hour or weekly limit (each plan has its own, such as 90% to keep some for yourself, or 100%), loops move to the next plan, and back once it has room. A move ends the loop's session at a quiet moment between runs and reopens it on the other account, in a console window on its PC. This needs messages turned on there.

When no plan has room, loops stop, and the manager resumes them by itself once one does: at the reset, or sooner if the limit lifts early (the PC checks every 15 minutes). The same goes for a loop whose request died on a usage limit, or on a billing or sign-in error. Its card says so, with a link to leave it stopped. The PC has to be on.

The manager never sees a token. To add an account, press Sign in on its row and pick the PC you're at. That PC opens a window running Claude Code's own sign-in, and Claude's page opens in your browser. Once you've signed in, the window saves the token in a Windows user variable named on this tab, such as `CLAUDE_SUB_SECOND_ULTRA`, and the row says Saved. Do it once on each PC that runs loops; it needs messages on. By hand, save the token from `claude setup-token` with `setx` instead. The PC reads it when it opens a session. Main is whatever account each PC is signed in to.

A plan with no reading lately (one just signed in, or one nothing runs on in a terminal) gets checked: a PC that has its token sends one tiny request on it, a few hundred tokens on Haiku, and Claude Code reports its use and reset times. Check now on its row does the same. The other limits come from Claude Code's status line, which `agentctl install` sets up when you don't have one of your own. `agentctl install --no-usage-line` leaves it out. Only sessions in a terminal run the status line: Claude Code in VS Code doesn't, so loops there send no readings.

Last 24 hours charts each account's use hour by hour: how many points of the weekly limit, and of the 5-hour limit, each hour used, as the status line showed them rising.

An account can also be a Claude Console API key, saved on each PC the same way. Loops never run on one, but tick Run reviews on an API key and reviews and Chat answers do. Without one, they run on the plan loops would use, and move to the next when it's at its limit. They run headless, so the monthly API credits that come with your plan pay for them instead of its limits. Those credits don't cover interactive Claude Code, which is how loops run.

</details>

<details>
<summary><picture><img src="Docs/assets/tab-reporting.svg" alt="Reporting: Where time and tokens go, by kind of work, project, day and model." width="880" align="top"></picture></summary>
<br>

Each report has a subtab of its own: Summary, Efficiency, Token usage, Kind of work, Projects, Models, Loops, Stories, Delux, Cache reads and Computers. The Summary has tokens per minute and the burn rate, the totals, and agent time and tokens per day. Pick a period from 5 minutes to a year, and filter every report to one project or model.

Efficiency shows how well the work is going: agent time per effort point, tokens per effort point, how many finished tasks came back within a week, and your own rating of the results, for each model and effort and over time. Rate finished work shows you one finished task at a time to score from 0 to 5, without saying which model did it. Accepted suggestions lists every token review suggestion you said yes to, with the project's tokens before it and after it was done.

Token usage shows where every token went. What the tokens were splits them by cause: tools (then each tool, program and kind of file), cache rebuilds and why, starting up, thinking, replies, reminders and prompts. Who used them splits them by project, loop, part of a loop, sub-agent, model, effort, kind of work, story, session, PC, size, day, weekday or hour, and any of those by any other. By story lists every story with its task's points and tokens per point. Per effort point puts each project's tokens over the points it finished, over time and by size of task. Review has a fresh, read-only session in the project's folder read the instructions and scripts behind the numbers and suggest how to do the same work with fewer tokens. Each suggestion can go to the project's lead loop, and shows its effect once done.

![The Reporting tab: tokens per minute, totals, and hours by kind of work.](Docs/screenshots/v2/reporting/reporting.png)

Per day, per project and per model, on the Summary, Projects and Models subtabs:

![Agent time and tokens per day, hours per project, and tokens per model.](Docs/screenshots/v2/reporting/reporting-per-day-projects-models.png)

The stories that took the most time, on the Stories subtab:

![The Stories table: each story with its project, kind of work, hours, requests and tokens.](Docs/screenshots/v2/reporting/reporting-stories.png)

The Plan view measures the same tokens against your subscription's allowance:

![The Reporting tab in Plan view.](Docs/screenshots/v2/reporting/reporting-plan-view.png)

Your PCs, on the Computers subtab: a tile for each PC across the top with its CPU, RAM and GPU, measured every minute while a Claude Code session is open on it. Pick one to see what uses it. Each Claude Code session counts with everything it started (its shells, MCP servers, dev servers and game builds), then come the busiest programs, the smaller ones together, and Windows itself.

- **CPU:** each one's share of the whole PC over the last minute, and how many cores' worth of work that is.
- **Memory:** how much is in RAM and how much is committed. What doesn't fit in RAM is compressed or sits in the page file, which slows the PC down.
- **GPU and disks:** how busy and how full they are.

![Computers: a tile per PC with CPU, RAM and GPU bars, then the picked PC's CPU by Claude Code session and program.](Docs/screenshots/v2/reporting/computers.png)

</details>

<details>
<summary><picture><img src="Docs/assets/tab-game.svg" alt="Runtime: How what your agents build runs on each machine: frame times, memory and crashes." width="880" align="top"></picture></summary>
<br>

Sessions grouped by machine, game or build. More in [Performance data from games and apps](#performance-data-from-games-and-apps).

![The Runtime tab: frame rate and frame times per machine, and the list of sessions.](Docs/screenshots/v2/runtime/runtime.png)

One session, with its frame rate, frame time and memory over the run:

![One game session with its charts.](Docs/screenshots/v2/runtime/session.png)

Crashes, and one crash report with what led up to it, the callstack and the end of the log:

![The Crashes list.](Docs/screenshots/v2/runtime/crashes.png)

![One crash report.](Docs/screenshots/v2/runtime/crash-report.png)

</details>

<details>
<summary><picture><img src="Docs/assets/tab-agents.svg" alt="Agents: Every live and recently stopped agent, in a table you can search." width="880" align="top"></picture></summary>
<br>

A project's sessions on one machine share a row.

![The Agents tab: one row per project and machine.](Docs/screenshots/v2/agents/agents.png)

Open a row to see each session:

![The Agents tab with one row opened to its sessions.](Docs/screenshots/v2/agents/agents-sessions-expanded.png)

One session's page: its story, a box to message it, and the work it finished with what to check.

![One agent's page.](Docs/screenshots/v2/agents/agent-detail.png)

Further down, its timeline of events:

![An agent's timeline.](Docs/screenshots/v2/agents/agent-timeline.png)

</details>

<details>
<summary><picture><img src="Docs/assets/tab-instructions.svg" alt="Instructions: The sentence that sets an agent up, and a button to update every PC." width="880" align="top"></picture></summary>
<br>

Once a PC is connected, the **New project** tab beside this one starts a project on it: say what it is, take over the setup, mechanics, style or world of one you have, add its first loop, and give the message it writes to Claude Code there.

Send an agent the sentence and it sets itself up. When you deploy a new version, **Auto-update all PCs** moves every connected PC to it: each PC downloads the new `agentctl` at its next heartbeat (about a minute, while a session is open), checks its SHA-256 against what the site deployed, and installs it. No need to visit each machine. `agentctl install --no-auto-update` turns it off on a PC.

![The Instructions tab: the sentence to copy, and the update and performance options.](Docs/screenshots/v2/instructions/instructions.png)

</details>

<details>
<summary><picture><img src="Docs/assets/tab-keys.svg" alt="Keys: Make and revoke machine keys and game keys." width="880" align="top"></picture></summary>
<br>

Anything that isn't you signs in with a key. A **machine key** is for the reporter on one PC; a **game key** can only send performance data, so it's safe in a build. Each key is shown once, and you can revoke one without touching the others. More in [How keys work](#how-keys-work).

![The Keys tab: machine keys and game keys.](Docs/screenshots/v2/keys/keys.png)

</details>

<details>
<summary><picture><img src="Docs/assets/tab-settings.svg" alt="Settings: Claude Code settings per project, phone alerts, and the header's tabs." width="880" align="top"></picture></summary>
<br>

**Project names** lists every name your projects go by, with what's under each. Rename one and everything under it goes along: tasks, loops, releases, assets, chats, feedback, tests and settings. Give two names of one project the same name to merge them, or remove a stray one. No folder has to be renamed: what PCs send under the old name goes to the new one.

**Project settings** sets Claude Code's settings for every session in a project, loops included: when conversations compact, the model and effort, thinking, fast mode, memory, and more. Each PC with a session in the project writes them into the project's `.claude/settings.local.json` and leaves the rest of that file alone. A setting left on Default isn't written.

![Project settings: pick a project, then its context and compaction settings.](Docs/screenshots/v2/settings/project-settings.png)

Model, effort and what goes into every request:

![Project settings: model, effort, thinking, fast mode and what goes into every request.](Docs/screenshots/v2/settings/project-settings-model-and-cost.png)

Phone alerts, hidden agents, and which tabs the header shows:

![The Settings tab: alerts, hidden agents and header tabs.](Docs/screenshots/v2/settings/settings.png)

A new phone alert: what to be told about, and for which projects.

![The New alert dialog.](Docs/screenshots/v2/settings/add-alert-dialog.png)

</details>

## How it works

![Claude Code sessions on your PCs report through agentctl with a machine key, and games and apps report with a game key, to the API on Azure Functions. The API stores data in Cosmos DB, serves the dashboard you sign in to with GitHub, and notifies your phone through ntfy.](Docs/how-it-works.svg)

Agent Manager Delux is two parts:

1. **The site:** a React UI and a small API on Azure Static Web Apps, with Cosmos DB (serverless) for storage. One script deploys it to your own Azure account, and on the Free plan it costs close to nothing. Only the GitHub logins you list can sign in.
2. **The reporter** (`agentctl`): one Node file on each PC, with no dependencies. Claude Code runs it from hooks in your user-level settings, so every session on that PC reports without you doing anything per session or per project. Each PC has its own key, which you can revoke on its own.

## What leaves your PC

The reporter sends:
- **Session events:** start and end, waiting on you, sub-agents, API failures, and token counts. The counts are broken down by the tool, the program and the kind of file they went to (`Bash`, `git`, `.ts`): names only, never a path or a command.
- **Tool activity:** the tool's name and its short description only. It never sends commands, their output, or file contents.
- **Your prompts,** up to 2,000 characters. Pasted text is replaced with `[pasted text]`, and the server masks anything that looks like a secret. To keep prompts on the PC, set `"prompts": false` in `~/.agent-manager/config.json`.
- **Git details:** the project's name, the branch, and a link to the commit, built from the repo's remote.

> [!NOTE]
> Everything goes to your own deployment and nowhere else.

## Performance data from games and apps

If your agents are building a game or an interactive app, the **Runtime** tab shows how it runs on each machine. Each run of the game is a session, and during the run the game sends a sample every few seconds:

- **Frame times:** FPS, the 50th, 95th and 99th percentile frame times, the slowest frame, and hitch counts. The 99th percentile shows stutter that an average hides.
- **Where the time goes:** game-thread, render-thread and GPU time, so you can see which one each frame waited on.
- **Memory and more:** memory, video memory, draw calls, ping, and up to 32 numbers of your own, each with its own chart.
- **Context:** the build, CPU, GPU, resolution and quality settings. You can compare runs across machines, builds and GPUs, and break one run down by level or scene.
- **Single slow frames,** so you have something to open in a profiler. Each session keeps its worst 50.

It's plain HTTPS and JSON, so it works from any engine. The game uses a **game key**, which can only send performance data. That makes it safe to ship in a build that runs on other people's machines. To set it up, point the agent working on the game at `<your site>/performance.md` ([read it here](web/public/performance.md)). That page covers what to send and how to do it without costing frames. Agents on a set-up PC can read the results back with `agentctl perf`.

Sessions and their totals are kept for a year. The detailed samples behind the charts are kept for 30 days.

## How keys work

There are two ways in. You sign in with GitHub and can see and change everything. Anything that isn't you (the reporter on a PC, a game, another service) uses a key that you make on the **Keys** tab.

A key looks like `am_<id>_<secret>` and goes in the `X-Agent-Manager-Key` header of every call.

> [!TIP]
> Not `Authorization`: Static Web Apps replaces that header before it reaches the API.

| Kind | Who uses it | What it can do |
| --- | --- | --- |
| **Machine key** | The reporter on one PC, or any agent or service you trust | Report agents and their work, fetch messages for its sessions, and read performance data. It can't read the dashboard, or make or revoke keys. |
| **Game key** | A game or app build | Send performance data, and nothing else. It can't read anything back, so it's safe in a build that runs on other people's machines. Any other call answers 403. |

What the server does with a key:

- **It's shown once.** The server stores only a SHA-256 hash of the key, so nobody can read it back later, including you. If you lose one, make another.
- **Each call is checked against the hash,** then against the key's kind. A missing, unknown or revoked key answers 401 with a line saying which.
- **Revoking** is a button on the Keys tab. It can take up to a minute to reach every server instance, because checked keys are cached for 60 seconds.
- **Each key is limited** to 10 calls a second, with bursts up to 20. More than that answers 429.
- **The Keys tab shows when each key was last used** (to within 5 minutes), so you can spot one that's idle or busier than it should be.

Make one key per PC and one per game, named after it. Then you can revoke one without touching the others, and each performance session shows which key sent it.

The design is in [Docs/Spec-v2.md](Docs/Spec-v2.md).

## Deploy to Azure

To have an agent do this for you, see [Get started](#get-started). To do it yourself:

```powershell
az login
./scripts/deploy.ps1 -OwnerLogins <your-github-username>
```

It creates the resource group `agent-manager` with a Static Web App (Free plan), a serverless Cosmos DB account and Application Insights, then builds and uploads the app. Sign-in is through GitHub, and only the GitHub usernames in `-OwnerLogins` can see anything; everyone else gets "isn't the owner account". Run it again to ship changes (`-SkipInfra` skips the Bicep step).

## Connect a PC

> [!IMPORTANT]
> Once per PC, and you run it yourself: Claude Code in auto mode won't let an agent change Claude Code's own settings.

The full steps are in [Docs/Claude-Code-Setup.md](Docs/Claude-Code-Setup.md). In short:

1. In Agent Manager Delux, open **Keys** and make a machine key named after the PC. Run the PowerShell line it shows, which saves the key as `AGENT_MANAGER_KEY`.
2. In your own PowerShell window on that PC, download `agentctl` from `<your site>/agentctl.js` into `~/.agent-manager`, then run `node "$HOME\.agent-manager\agentctl.js" install --url <your site> --allow-messages`, then `doctor`.

`install` adds hooks to `~/.claude/settings.json` (backed up first). From then on every session reports in the background:

- **What it reports:** session start and end, prompts, tool activity, waiting on you, sub-agents, and API failures. For the details, see [What leaves your PC](#what-leaves-your-pc).
- **Closed windows:** a heartbeat process, started by the hooks, checks every 60 s which Claude Code processes are still alive.

Run `node "$HOME/.agent-manager/agentctl.js" doctor` to check a PC.

## For contributors

<details>
<summary><b>Layout</b></summary>

| Folder | What it is |
| --- | --- |
| `shared/` | The data contract (types, validation, state rules, secret masking) used by everything else. |
| `api/` | Azure Functions (Node, v4 model), bundled into one file. Ingest for agents (machine keys) and reads for the UI (owner sign-in). |
| `web/` | React + Mantine UI. `public/instructions.md` is the page agents read; `public/staticwebapp.config.json` sets routes and sign-in. |
| `reporter/` | `agentctl`, the Claude Code reporter: one Node file that the hooks run. Built into `web/public/agentctl.js` so agents can download it. |
| `infra/` | `main.bicep`: Static Web App, Cosmos DB serverless, Application Insights. |
| `scripts/` | `deploy.ps1`: creates or updates the Azure resources, builds, and uploads. |

</details>

<details>
<summary><b>Run it locally</b></summary>

```powershell
npm install
Copy-Item api/local.settings.example.json api/local.settings.json   # then set DEV_OWNER to any name
npm run build -w reporter            # puts agentctl.js in web/public
npm run dev:api                      # http://localhost:7071 (needs Azure Functions Core Tools 4)
npm run dev:web                      # http://localhost:5173, proxies /api to the Functions host
```

Locally, data is kept in `api/.local-store.json` and `DEV_OWNER` stands in for a signed-in owner (ignored in Azure). Tests: `npm test`. Types: `npm run typecheck`.

</details>
