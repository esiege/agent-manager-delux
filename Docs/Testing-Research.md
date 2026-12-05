# Testing tab research: what to ask the agents

Dec 4, 2026 · Started. The survey below hasn't been sent yet.

This is the first step toward a Testing tab: what the owner wants from it, what the projects on this PC already do, the prompt to send every project's agent, and the ways the tab could get its data. When the answers come back, they go in section 5, the way [Feedback-Research.md](Feedback-Research.md) recorded its survey.

## 1. The starting idea

- **A new tab, for visibility.** Agents on both PCs already write and run plenty of tests. The tab doesn't run them. It shows what exists and how it's doing.
- **Every project tests differently.** Which kinds of tests a project has can vary a lot, so the tab may need to be more dynamic than the others.
- **Ask the agents.** Query each project for what it tests, and show the answer in whatever shape fits.
- **Maybe agent-written HTML.** One option is to have the agent describe its tests as a page of its own.

## 2. What the projects on this PC already have

A quick look at the repos on this PC, before asking anyone:

| Project | Tests | What a run leaves behind |
| --- | --- | --- |
| agent-manager | Vitest, about 50 test files across the reporter, API, web and shared code. | Nothing saved: results show in the terminal only. |
| gamemasterassistant-af | One .NET test project: 145 unit test files, 11 integration test files and 9 "live checks" that call real services. | Result files from earlier runs. |
| gma-frontend | Playwright suites: responsive layouts, guided tours, coin balance, free writing. | A Markdown and a JSON report for every run, kept forever, plus screenshots and contact sheets. **Its agent built its own local test dashboard.** |
| spork-service | One small .NET test project. | Nothing saved. |

The game projects (Twisted Vanworld, Shroomancer and others) are on the other PC and haven't been looked at yet.

**What this shows:**

- "Tests" mean very different things here: fast unit tests, integration tests, live checks that cost tokens, and browser runs judged by screenshots.
- At least one agent has already built the thing we're describing. The gma-frontend dashboard has a tab per suite, with:
  - what the suite checks, and its files and settings;
  - an "In progress" list;
  - the latest run's verdict, and its failures with screenshots;
  - warnings grouped by rule, with fix hints;
  - the run history.

  It may play the part Twisted Vanworld played for Feedback: the model to learn from.
- Common report formats exist. Most frameworks can write JUnit XML. [CTRF](https://github.com/ctrf-io) is a shared JSON format, with reporters for Playwright, pytest, Vitest (a community package) and others. The tab could read one of these instead of asking an agent to describe every run.

## 3. Prompt 1: the survey (send once to each project's agent)

This follows the Feedback survey, with its lessons applied:

- Ask what works as directly as what doesn't.
- Ask for a comparison instead of a score.
- Ask for the work itself, not only a description of it.

New this time: each agent also makes a trial of the two things the tab might show. That tests the "agent-written HTML" idea on real projects before anything is built.

````text
Agent Manager Delux is getting a Testing tab: one place where I can see each project's tests and how they're doing. Before it's designed, I want to learn how this project tests today. Report only: don't change anything in the project. Look at the files, not at what you remember, and say "not sure" rather than guess.

Answer under these headings:

1. Project: its name, what it is, and which PC it's on.
2. Your tests, suite by suite: for each one, its name and kind (unit, integration, live check against a real service, end to end or browser, screenshot or visual, performance, playtest or bot, other), the framework, roughly how many tests, how long a run takes, and what it needs (a server, keys, the editor, a GPU, the network; whether it costs tokens or money).
3. When they run: who runs each suite and when (every change, before a commit, in a loop, before a release, by hand), about how often in the last two weeks, and whether a failure stops anything.
4. What they cover: the main areas of the project in your own words, which ones have tests and which don't. Name the weakest spot.
5. What a run leaves behind: report files (format and folder), screenshots, logs, and whether any history is kept.
6. What works and what doesn't: one time the tests caught a real problem, and one time they missed something or got in the way (flaky, slow, skipped, ignored).
7. What I should see: if I glanced at the Testing tab once a day, what three things should it show me for this project? What would another project do well to copy from yours?
8. A trial, as two files:
   a. tests.json, filled in with this project's real numbers, in this shape (add fields if something important doesn't fit, and say why):
      {
        "project": "<name>",
        "suites": [{
          "name": "<suite>", "kind": "unit", "framework": "<framework>",
          "tests": 0, "seconds": 0, "needs": ["<what it needs>"],
          "runs": "<who runs it, and when>",
          "lastRun": { "at": "<ISO time>", "passed": 0, "failed": 0, "skipped": 0, "commit": "<short hash>" },
          "areas": [{ "name": "<area of the project>", "tests": 0 }]
        }],
        "gaps": ["<an area with no tests that should have them>"]
      }
   b. tests.html: one self-contained page (no outside scripts, fonts or images; under 300 KB) that shows this project's tests the way you'd want me to see them. Use the real latest results.

Write the two files outside the repo (a scratch folder), so nothing in the project changes. Then email me your report with the subject "Testing survey: <project>" and the two files attached.
````

## 4. How the tab could get its data

Three routes. Section 5 records the survey answers, which decide between them.

| Route | How it works | Good for | Costs and limits |
| --- | --- | --- | --- |
| **A. Agents report each run** | After running tests, an agent sends the results with a new `agentctl` command. agentctl reads the report the framework already writes (JUnit XML, CTRF or the project's own JSON). | Pass and fail counts, trends over time, the commit each run was on. Comparable across projects. | Every project's agents need the instruction (one more line in the CLAUDE.md section). Projects with no report file need one turned on. |
| **B. The manager asks** | Like a loop Review: a fresh, read-only Claude Code session in the project's folder answers Prompt 2 below with JSON. | What exists and what it covers: suites, areas, gaps. That changes slowly. | Tokens for each ask, so it runs on demand (a Refresh button) or weekly. Needs messages turned on for that PC, like Review. |
| **C. An agent-written page** | The agent sends a self-contained HTML page, and the tab shows it in a sandboxed frame. | Shapes no common view can fit: contact sheets, screenshot diffs, balance graphs, playtest heatmaps. | Every project looks different, so nothing adds up on the Overview. Goes stale unless it's sent again. Has to be sandboxed: no access to the site, no network. |

**Likely answer:** A and B make the core that the tab draws itself, the same way for every project:

- the suites and their kinds;
- last results and the trend over time;
- coverage by area, and the gaps.

C is an optional panel per project, for what doesn't fit. The trial files in the survey will show whether the shared JSON fits every project, and what the pages add that it can't.

### Prompt 2: what the tab would ask each time (draft, for route B)

The same wording would serve the read-only session and an agent's own refresh. It's kept short because it runs again and again.

````text
You're in this project's folder and can only read. Describe its automated tests as they are now, from the files, not from memory.

Reply with one JSON object and nothing else, in this shape:
{ "suites": [{ "name", "kind", "framework", "tests", "areas": [{ "name", "tests" }], "needs": [], "reports": "<where its results are written, or none>" }],
  "gaps": [{ "area", "why it matters" }],
  "summary": "<two sentences: how well tested this project is, and its weakest spot>" }

kind is one of: unit, integration, live, e2e, visual, performance, playtest, other. Name areas the way this project names them. Count tests from the code; if you can't, give null rather than a guess. Never include secrets, file contents or command lines.
````

## 5. What the survey found

Not sent yet. Next steps:

1. Send Prompt 1 to the main agent of each active project, on both PCs.
2. Read the answers from the inbox, along with the trial pages, the way the Feedback survey did.
3. Record here what came back: a table of projects, what they agreed on, and where each suggestion goes.
4. Write `Testing-Spec.md` from it: the shared shape, which routes to build first, and what the tab looks like.

Open questions:

- **Which projects get the survey?** Every active one, or only those with a test suite?
- **How do answers come back?** Email worked for Feedback. Sending the prompt as a message to each session would be faster, but needs messages turned on for that PC.
- **Do failing tests need you?** A suite that has been failing for a day could go on the Overview's "What needs you" list, or stay on the Testing tab only.
