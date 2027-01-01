// agentctl: reports the Claude Code sessions on this PC to Agent Manager Delux.
// One file, Node built-ins only. See `agentctl help`.

import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import {
  INSTRUCTIONS_UPDATED,
  INSTRUCTIONS_VERSION,
  REPORTED_STATES,
  WORK_TYPES,
  AGENTCTL_COMMAND,
  FEEDBACK_AGENT_STATUSES,
  describeFeedback,
  feedbackStatusLabel,
  formatQueue,
  loopQueues,
  loopWords,
  offQueueTask,
  queueCandidates,
  queuedStatus,
  queuedTasks,
  staleHours,
  type LoopQueueResponse,
  normalizeTaskKey,
  taskKeysIn,
  type FeedbackCreateResponse,
  type FeedbackDetailResponse,
  type FeedbackInboxResponse,
  type FeedbackLinkTasksResponse,
  type FeedbackMedia,
  type FeedbackQuestion,
  type ReleaseCreateResponse,
  type ReleaseMoveResponse,
  EVERY_RELEASE,
  instructionsFor,
  sameRelease,
  type ReleasePlan,
  type ReleaseProgressResponse,
  type ReleasesResponse,
  type Loop,
  type LoopComment,
  type LoopReview,
  type SuggestionTitle,
  type UntitledSuggestion,
  type LoopJob,
  type LoopDraftResponse,
  subLimitsNotice,
  taskLevelsNotice,
  levelLine,
  type LoopRunResponse,
  type LoopsResponse,
  type WriteResponse,
  TASK_LIMITS,
  TASK_POINTS,
  TASK_POINTS_ABOUT,
  TASK_PRIORITIES,
  TASK_PRIORITY_LABEL,
  TASK_STATUS_LABEL,
  TASK_STATUSES,
  compareTaskKeys,
  dependentsOf,
  openDependencies,
  tasksByKey,
  taskPointsOf,
  taskPriorityOf,
  taskStatusOf,
  HOLD_NEEDS_REASON,
  type Task,
  type TaskCommentResponse,
  type TaskProjectComment,
  type TaskDetailResponse,
  type TaskImportResponse,
  type TaskCommitsResponse,
  TASK_COMMIT_LIMITS,
  type TaskStatus,
  type TaskSummary,
  type TasksResponse,
  type TaskWriteResponse,
  cadenceFlag,
  formatCadence,
  loopEverySeconds,
  loopPurpose,
  parseCadence,
  releasedAtOf,
  releaseUploadPercent,
  releaseNameOf,
  LIMITS,
  standardLoopStatus,
  LOOP_STATUSES,
  LOOP_SUMMARY_LENGTH,
  type ReportInput,
  type ReportResponse,
  type ReportedState,
  type WorkType,
  reportTitle,
  isOpenStatus,
} from '@agent-manager-delux/shared';
import { eventCommand } from './events';
import { retroCommand } from './retro';
import { artifactsCommand, artifactsScanned } from './artifacts';
import { assetsCommand } from './assets';
import { spoolTestLogs, testsCommand } from './testsCmd';
import { connectorsCommand } from './connectorsCmd';
import {
  FeedbackFileError,
  QUESTION_FLAGS,
  captureScreen,
  questionFromFlag,
  readFeedbackFile,
  readForm,
  type FeedbackFile,
  type QuestionFlag,
} from './feedback';
import { releaseLinkArg } from './release';
import { ConfigError, defaultMachineName, loadConfig, writeMachineName, type Config } from './config';
import { parseArgs, UsageError, type ParsedArgs } from './args';
import { BUILT_UPDATE_LOG, noticeAfterUpdate, noticeDue, noticeText, parseUpdateLog, readNotice, versionOf, writeNotice } from './notice';
import { ensureDaemon, runDaemon } from './daemon';
import { steamCommand } from './steam';
import { runYouTube } from './youtube';
import { keepUpload, sendReleaseFiles, uploadFileArg } from './releaseUpload';
import { signInReportCommand } from './signin';
import { approvalsReportCommand } from './approvals';
import { runLockReview, runReview, runTaskReview, runTestReview, runTokenReview } from './review';
import { runChat } from './chat';
import { runEstimate } from './estimate';
import { endWith } from './exit';
import { fileSha256, lastAttempt } from './selfupdate';
import { logLine, readJsonFile, writeJsonFile } from './files';
import { projectNow } from './projectNames';
import { commitInfo, commitWebUrl, findRepoRoot, hasUncommittedChanges, originUrl, projectName, readBranch, readHead, ownCommitInfo, resolveCommit } from './git';
import { compactLoopReminder, planHook, type HookInput, type PlannedReport } from './hook';
import { cadenceNotice } from './loopCadence';
import { removeAllInboxes, syncInbox } from './inbox';
import { home, paths } from './paths';
import { ancestors, isAlive } from './proc';
import { get, getFile, post, postFile, SendError } from './send';
import { crashesCommand, perfCommand, PerfUsageError } from './perfcmd';
import {
  addSubagent,
  listPermits,
  listSessions,
  listSubagents,
  removePermit,
  writePermit,
  type SessionRecord,
  loopAfterRun,
  loopForStatus,
  readContext,
  readInbox,
  readSendState,
  readSession,
  removeSubagent,
  writeContext,
  writeSendState,
  writeSession,
  type SessionContext,
} from './sessions';
import { PERMIT_EVENT, hasAgentctlHooks, hasAgentctlStatusLine, hasPermitHook, withAgentctlHooks, withAgentctlStatusLine, withoutAgentctlHooks } from './settings';
import { keepLimits, markLimitHit, statusLineText, subscriptionFromEnv, type StatusLineInput } from './limits';
import { clearPermits, decisionOutput, expirePermit, PERMIT_WAIT_MS, permissionAsk, waitForDecision } from './permit';
import { splitChecks } from './result';
import { scanTaskFolder, type ScanResult, type ScannedTask } from './tasks';
import { readCommitsState, readTaskCommits, writeCommitsState } from './taskCommits';
import { changedTasks, lockTaskFolder, rememberTaskFolder, taskFolders, unlockTaskFolder } from './taskSync';
import { instructionsTokens } from './managerUsage';
import { subCallsOutput } from './subCalls';
import { readCommitsMade, readTranscript, readUsage } from './transcript';

const HELP = `agentctl: reports the Claude Code sessions on this PC to Agent Manager Delux.

  agentctl install --url <url> [--key <key>] [--machine <name>]
      Saves the URL and machine key, checks them, and adds the reporting hooks to
      ~/.claude/settings.json (backing it up first). The key defaults to AGENT_MANAGER_KEY.
      Run again after downloading a new agentctl.js to update: the URL and key are kept.
      --allow-messages lets you send messages to this PC's sessions from their page in Agent
      Manager; --no-messages turns that off again. Off by default; the choice is kept on update.
      --allow-approvals lets you approve or deny this PC's permission prompts, and answer its
      sessions' questions, from Agent Manager Delux; --no-approvals turns that off again. Off by
      default; the choice is kept on update.
      It also sets Claude Code's status line, unless you have one: the model and your plan's
      5-hour and weekly use, which the Subscriptions tab and failover go by. --no-usage-line
      leaves it out; the choice is kept on update.
  agentctl uninstall          Removes the hooks (the config stays).
  agentctl status "<text>" [--state working|waiting|idle]
      Sets this session's one-line activity. Run it from a Claude Code shell.
  agentctl story "<text>" [--type <kind of work>]
      Sets the story this session is on: the ticket and its title, or a one-line summary of the
      goal. "agentctl story --clear" goes back to the one worked out from the branch and the
      session's title. --type says what kind of work it is, for the Reporting tab: one of
      ${WORK_TYPES.join(', ')}.
  agentctl task "<text>"      Sets the technical step it is on, until the next prompt (or --clear).
  agentctl done "<summary>" [--check "<what you should see>"]... [--title "<name>"] [--uncommitted]
      Reports finished work: the commit (its subject is the title, linked to GitHub), the prompt,
      the summary (Markdown; "-" reads it from stdin) and acceptance checks. Commit first: it
      refuses while there are uncommitted changes, unless --uncommitted.
  agentctl feedback ask "<title>" [--body "<Markdown>"] [--image <file>]... [--video <file>]...
                  [--audio <file>]... [--file <file>]... [--caption "<file>=<text>"]... [--screen] [question flags]
                  [--form <file>] [--group <tag>] [--follows <id>] [--supersedes <id>]
                  [--task <key> [--game <name>]] [--wait <seconds>] [--json]
      Asks the person for feedback on the Feedback tab: one item, named in the title. --body is
      Markdown ("-" reads it from stdin): what's built, what changed, what the question is not
      about, the default you go ahead with if they don't answer. Files up to 25 MB: pictures, clips and
      sounds show; any other file (--file, such as a log) is a download. --screen captures the screen as a PNG (macOS, Linux).
      Question flags, in order (without any, they get one free-text box):
        --question "<question>"                    free text
        --choice "<question>|<the option you recommend>*|<other option>"
                                                   pick one; * marks the one you recommend (only
                                                   one), as does "(recommended)" after its label
        --multi "<question>|<option>|<option>"     pick any
        --rating "<question>|<low end>|<high end>[|<didn't see it>]"   1 to 5, and optionally n/a
      --form <file.json> ("-" for stdin) takes the full form instead: a list of questions, each
      {type: text|choice|rating, prompt, options: [{label, detail, media}], recommended (an
      option's label or id), multiple, max, low, high, notApplicable, media}. Ids are optional.
      A media entry is a path or {"file": "<path>", "caption": "<text>"}; every file it names is
      attached for you, and a missing one stops it before anything is sent. --group tags it (a
      release: "v0.20.0"). --follows <id> makes it the next round of an earlier request;
      --supersedes <id> replaces one (the old one is closed). --task <key> names the task that
      can't go on without the answer: it waits as Blocked on the Tasks tab, and goes back to work
      when the person answers, dismisses or closes it; take the next task meanwhile. --wait waits that many seconds for
      the answer and prints it. --json prints {id, url, questions, attached, notAttached}.
      If a file doesn't attach, it says so and exits 7.
  agentctl feedback <id> [--wait <seconds>] [--save <folder>] [--json]
      Prints the request and the person's answer; reading an answer tells them you've seen it.
      --save downloads the files they attached to their answer.
  agentctl feedback status <id> planning|implementing|closed|followup [--note "<text>"]
      Tells the person what you're doing with their answer. Close it with a note in their words.
      A playtest note gets its task when it's sent; it follows: implementing starts it, closed
      finishes it.
  agentctl feedback status <id> filed --task <key> [--game <name>] [--note "<text>"]
      Says you filed it as a task: the Releases and Feedback tabs show "Filed as task" and link to
      it. A task whose description cites the request's id links by itself when it's saved. A
      note's own task is dropped then, while nobody has worked on it.
  agentctl feedback link-tasks [--json]
      Links playtest notes to the tasks that cite their id, for tasks saved before notes were
      linked, marks the ones whose task was there first, and gives each note still being worked
      on that has no task the one a sent note gets (running it again changes nothing).
  agentctl feedback list [--group <tag>] [--json]
      Your requests that aren't closed yet, and where each one is (--json: with answered/viewed).
  agentctl release "<version>" (--url <link> | --upload <file>) [--title "<name>"] [--notes "<Markdown>"]
                  [--notes-file <file>] [--comment "<text>"] [--link "<label>=<url>"]...
                  [--screenshot <file>]... [--date <YYYY-MM-DD>] [--game <name>]
                  [--product <name>] [--type <game|website|artifact>] [--json]
      Announces a release on the Releases tab: its version, where it is (--url: the GitHub
      release, store page or download), its change notes (Markdown; "-" reads them from stdin)
      and your comments (what to try first, what's known to be rough). --link adds more links,
      such as downloads; --screenshot attaches a picture (PNG, JPEG, WebP, GIF; up to 6).
      --game defaults to this session's project: one name for everything that belongs to the
      game. For a guide, a site or a roadmap of the game, keep --game and name the thing with
      --product "Field Guide", on every send of it. --type says what it is: a game build, a
      website, or an artifact (a published page: a guide, a roadmap). Sending the same game and
      version again corrects that release: only what you give changes (--url isn't needed
      then), and an empty value clears one (--comment "", --link ""). --date is when it came out
      (default: now); give it when announcing an older release, or to correct one.
      --upload sends a file (a build's zip) to the person's Google Drive after the release is
      announced: it returns at once, the Releases tab shows how far it is, and the release links
      to the file when it's up. The person can cancel it there and start it again later. Leave
      the file in place until it's uploaded.
  agentctl release list [--game <name>] [--type <game|website|artifact>] [--limit <n>] [--json]
      Lists releases sent so far, newest release date first.
  agentctl release move "<game name they have now>" --game <the game> [--product <name>]
                  [--from-product <name>] [--dry-run]
      Puts releases announced under the wrong game name under the right one, as a product of
      it if --product is given. Their links, notes and screenshots stay.
  agentctl release plan [--game <name>] [--product <name>] [--for "<release>"] [--json]
      The version to give the next release and whether one is due, from the release settings
      the person sets on the Releases tab: the cadence (when they say, on a schedule, or after a
      number of finished stories) and the versioning (MAJOR.MINOR.PATCH: MAJOR is theirs, MINOR
      goes up after enough stories or releases, PATCH for anything smaller, such as a critical fix).
      Then the person's instructions for each kind of release (what to hide, turn on or add):
      follow them. --for "Steam friends test" prints only those of that release.
  agentctl release progress "<what you're doing now>" [--version <v>] [--game <name>]
                  [--error "<what went wrong>"] [--retry <n/of>] [--blocked "<what stops it>"]
      Says where a release you're working on is: the Releases tab shows it on the incoming
      release, with the steps before. Post at each step (build, test, upload, announce), at
      each error and retry, and with --blocked when it can't go on (a post without --blocked
      clears it). Announcing the release ends it.
  agentctl steam [--game <name>] [--json]
      How each game's Steam upload stands: its build, its steps and its last run.
  agentctl steam check --game <name>
      Runs the steps before the upload, in a window on the PC its profile names. A step that signs in
      to Steam waits for the person there: never ask for that sign-in. Only the person starts an
      upload, on the Releases tab.
  agentctl event [list] | event <id> [--wait <seconds>]
      Shutdowns, PC reservations, cleanups and announcements on or coming up,
      and who each one still waits for.
  agentctl event reserve "<what for>" --minutes <n> [--at <time>] [--machine <pc>]
      Reserves this PC (or another) for you alone, such as for a test nothing may disturb: its
      other loops start no heavy work until it's over. You're messaged when they've stood by.
      --at: +30m, 22:00 or a date and time; now when left out.
  agentctl event add shutdown|upgrade|cleanup|notice "<title>" [--details "<text>"] [--at <time>]
                  [--minutes <n>] [--machine <pc> | --all]
      Adds one for this PC: a shutdown or upgrade holds its loops, a cleanup asks each to do
      its part, a notice only tells them.
  agentctl event ready <id> ["<note>"] | event busy <id> "<why, and how long>"
      Says you've stood by (or done your part), or that you need longer.
  agentctl event done <id> | event cancel <id>
      Ends or calls off one you added.
  agentctl retro format
      The Retro tab: each loop's day, and what to change. Prints the files write and review take.
  agentctl retro write "<loop>" --file <retro.json> [--event <id>] [--day <YYYY-MM-DD>] [--game <name>]
      Sends the loop's retro (--event: the retro event it answers): a summary (worked on, successes, failures) and at most two
      items (Add, Keep, Drop, Improve), only for what needs the person or touches other loops.
      Sending again replaces its undecided items.
  agentctl retro review "<loop>" --file <review.json> [--day <YYYY-MM-DD>] [--game <name>]
      The lead's review of another loop's retro: corrections, a yes or no on each proposal with
      the reason, and items of its own.
  agentctl retro themes "<lead loop>" --file <themes.json> [--event <id> | --day <YYYY-MM-DD>] [--game <name>]
      The lead's 3 to 5 themes over the loops' retros, one decision each (the latest retros when
      no event or day is given). Sending again replaces its undecided themes.
  agentctl retro list [--day <YYYY-MM-DD>] [--game <name>] [--json]
      The themes and retros, with each item's id, review and the person's answer (30 days with --json).
  agentctl assets [list] [--folder <name>] [--kind audio|video|image|other] [--game <name>] [--json]
      The Assets tab: the game's music, sound effects, pictures and videos, each with its id.
  agentctl assets get <id> [--save <folder>]
      Saves one asset's file to the folder (this one when left out), under its file name.
  agentctl assets add <file> [--folder <name>] [--name "<name>"] [--game <name>] [--replaces <id>]
      (the same file name in the same folder makes a new version; the earlier one is kept)
      Adds a file to the Assets tab, such as a promo clip or a sound you made (up to 2 GB).
  agentctl artifacts [list] [--game <name>] [--json]
      The Artifacts tab: the Claude artifacts made for each project. What you publish gets there by itself.
  agentctl artifacts add <claude.ai link> [--title "<title>"] [--game <name>]
      Adds one agentctl can't see, such as one made in the Claude app. For one that's listed already,
      --game moves it to that project and --title renames it in the list.
  agentctl artifacts scan
      Reads this PC's older transcripts for artifacts. The first session after an update does it by itself.
  agentctl connectors [list] [--json]
      The Connectors tab: the skills, plugins and MCP servers this PC's Claude Code has.
  agentctl connectors scan [--repo <folder>] [--game <name>] [--force]
      Sends them now (names, descriptions and kinds only). Each session's start does it by itself.
  agentctl connectors add skill <name> --description "<when to use it>" (--file <notes.md> | --body "<steps>") [--every-pc]
      Writes a project skill into this repo's .claude/skills for you to commit: do it when you keep
      repeating, or being told, how something is done here. --every-pc: for every session on every PC.
  agentctl connectors add plugin <name>[@<marketplace>] [--source <owner/repo>] [--game <name> | --every-pc]
  agentctl connectors add mcp <name> (--url <https url> | --command <cmd> [--arg <a>]...) [--game <name> | --every-pc]
      Has the PCs add a plugin or an MCP server (only with messages on; never pass keys).
  agentctl tests [list] [--game <name>] [--days <n>] [--json]
      The Tests tab: test runs agents made. Runs in your own shell are picked up by themselves.
  agentctl tests add "<command>" [--output <file>] [--passed <n>] [--failed <n>] [--duration <seconds>] [--job <id>] [--lock <name>] [--game <name>]
      Reports a run agentctl can't see, such as one a script or a game build made.
      Its time: --duration, else the runner's own, else how long --output's log was written to.
      In a queue job it links the run to the lock it held (AGENT_MANAGER_JOB, or --job); a script
      outside the queue can name its lock with --lock (or AGENT_MANAGER_LOCK).
  agentctl tests catalog [--game <name>] [--undescribed] [--json]
      The project's tests as the Tests tab lists them, each with its id and description.
  agentctl tests describe <test id> "<what it checks>"
      Gives a test its description on the Tests tab, in a sentence or two.
  agentctl tests scan [--repo <folder>] [--game <name>]
      Sends this repo's tests (names, lines and code) to the catalog now. It also happens by itself
      after a request that ran tests.
  agentctl tasks [list] [--status <status>] [--all] [--game <name>] [--json]
      The project's tasks, from the Tasks tab: In progress and New, and how many are Done (--all
      lists those too). The project is this session's, or --game.
  agentctl tasks add "<title>" --effort <points> [--key <O-009>] [--body "<Markdown>" | --body-file <file>]
                  [--type <kind of work>] [--group "<sprint or epic>"] [--status <status>] [--related <key>,<key>] [--depends-on <key>,<key>] [--game <name>]
      Adds a task. Without --key it gets the next free T-<n>. Name your story after its key
      (agentctl story "T-12: <title>") and it goes to In progress by itself.
      --effort is required: how much work it is, in points, 1 tiny, 2 small, 3 medium, 5 large,
      8 very large, 13 huge (split it), 21 massive (100 hours or so: split it or find a cheaper
      way). Tell the person the effort of what they ask for, and when it goes up.
  agentctl tasks start|done|block|hold|drop <key> [--note "<text>"] [--commit <sha>]
  agentctl tasks move <key> new|doing|blocked|hold|done|dropped [--note "<text>"] [--commit <sha>]
      Moves a task on the board; the note says why (what it's blocked on, what's left). On hold
      parks it (no loop takes it until it's moved back) and needs --note with the reason. In a
      loop's run the loop is named on it. One task is one commit where it can be, its subject
      starting with the key ("T-12: ..."): done links HEAD when its subject names the task, or
      --commit links the one given, and later sessions read the work there (git show).
  agentctl tasks edit <key> [--title "<title>"] [--body "<Markdown>" | --body-file <file>]
                  [--type <kind of work>] [--group "<name>"] [--priority low|normal|high|extra-high]
                  [--effort <points>] [--note "<text>"] [--related <key>,<key>] [--depends-on <key>,<key>]
      The person sets a priority on the Tasks tab; take Extra high and High first. A task whose
      size turned out other than its points said: set the points it was.
  agentctl tasks relate <key> <key> [<key>...] | tasks unrelate <key> <key> [<key>...]
      Links the first task to the others as technically related (the same code or system), both
      ways; unrelate takes links off. A loop that starts on one (its story's key, or its queue) is
      told the open related ones, to do them in the same pass and ship them in one build. Link a
      task you add to the ones it goes with (tasks add ... --related T-3,T-7 does it at once).
  agentctl tasks depend <key> <key> [<key>...] | tasks undepend <key> <key> [<key>...]
      The first task can't start before the others are done (or dropped); undepend takes that off.
      Until then it waits: loops are given other tasks, and a session that starts it is told what it
      waits for. tasks add ... --depends-on T-3,T-7 does it at once.
  agentctl tasks estimate [--game <name>] [--limit <n>] [--dry-run]
      Guesses the effort points of the project's tasks that have none (an import, an older
      agentctl), from their title and description, with Claude Code here, and marks them as
      guesses. The heartbeat runs it by itself when tasks come in without points.
  agentctl tasks show <key> [--save <folder>] [--json]
      One task with its description, history and comments. Its pictures are saved to a folder
      (under the agentctl folder, or --save's) and their paths printed: look at them.
  agentctl tasks reply <key> "<your answer>" [--game <name>]
      Answers the person's comments on a task (they come into the session as a message, and
      show in tasks show and tasks list). Also for saying something about the task unasked.
  agentctl tasks answer <comment id> "<your answer>" [--game <name>]
      Answers the person's comment on the project's tasks as a whole (it comes into the session
      as a message, with its id).
  agentctl tasks import <folder> [--game <name>] [--skip <file or folder name>]... [--dry-run] [--json]
      Reads a folder of task files into the Tasks tab: Markdown files in status folders (todo,
      in-progress, blocked, done, backlog) and files or folders named like a story (story-12...,
      bug-3...). The project is the folder's repo unless --game. Importing again updates them,
      matched by file or key, even after a file moved to another status folder. A file's "Loop:"
      line names the loop it's for, and a finished task links the commit that finished it.
      --dry-run shows what it would add and change without sending anything.
  agentctl tasks sync [--repo <path> | --all] [--days <n>] [--quiet]
      Sends what changed in the task folders this PC imported (in this repo, or --all), and every
      commit since the last sync whose subject names a task (jobs' commits too), so the task's page
      lists all its commits and what each changed. --days <n> sends those of the last n days again.
      A request that ends with a commit or ends a loop's run starts it in the background.
  agentctl loop run "<name>" [--every <cadence>] [--status <name>] [--instructions "<Markdown>"] [--wake]
                  [--instructions-file <file>] [--game <name>] [--json]
      Run it at the start of every run of a loop (work you repeat on a schedule). It makes the
      loop on the Loops tab the first time, starts the run's timer, and prints what to follow:
      the loop's instructions (the person can edit them there, so these are the ones in force),
      their comments, the cadence in force (schedule the next run by it), or that they paused it.
      --every is how often the loop runs: 5m, 30m, 1h, 1d. Once the person sets a cadence (on the
      Loops tab, or by asking you: see loop set --asked), theirs is in force and --every doesn't
      change it. --instructions is kept only while the loop has none.
      --status starts the run in that status (see loop status).
      After idle runs in a row it says to wait longer, then to stop the schedule until a message
      comes; --wake runs it anyway, when the person asked for the run or you know of work.
      Until the request ends, its tokens and finished work count for the loop. End the run's
      final message with a line of its own, "Run: <what this run did>", or "Idle: <why>" when
      there was nothing to do: that line ends the run, without a call to loop end.
  agentctl loop status "<what it's doing now>" [--lock <name>]
      Required: says what the run is doing now, as a short category you reuse: "Build", "Tests",
      "Playtest", "Locked" (waiting for something another loop has: name it with --lock, the same
      name its jobs use, so the Locks tab shows which lock holds the loops up). Three words at most, no
      details: those go in the run's "Run:" line. The Loops tab adds up the
      time in each. It lasts until the next status or the end of the run; --clear ends it.
  agentctl loop end "<what this run did>" [--idle] [--status <name>]
      Ends the run with one line for the person. --idle says there was nothing to do. Don't
      use it: the final message's "Run:" or "Idle:" line ends the run for free, where this
      call on its own costs a whole extra request.
      --status names the run's time no status covered. A run that did something and named
      no status can't end without it.
  agentctl loop job queue "<Build|Tests|Tour>" [--lock <name>] [--task <key>] [--reason "<what it does>"] [--running] [--loop <loop id or name>] [--game <name>]
  agentctl loop job start <job id> [--reason "<what it does>"]
  agentctl loop job done <job id> [--failed]
      Work a run hands to a queue (a build, a test run, a tour waiting for a lock): queue prints
      the job's id (and only that, so a script can keep it); the queue says start when the job
      gets the lock and runs, and done when it's over. The Loops tab shows its time on the run
      that queued it: queued as Locked, running as its name. In a run, the loop is the open one;
      a queue script outside the session gives --loop (or AGENT_MANAGER_LOOP), and can take the
      job id from AGENT_MANAGER_JOB. --lock (or AGENT_MANAGER_LOCK) names the lock the job waits
      for: the process jobs take turns at ("build", "editor"), one name per process, the same in
      every loop and script. The Locks tab groups waits by it and shows which jobs held each
      lock; unnamed, each kind of job is one lock.
      --task (or AGENT_MANAGER_TASK) names the task the job is for ("T-12"); without it, the
      job takes the story the loop's session is on, which may be another of its tasks.
      --reason (or AGENT_MANAGER_REASON) says in a few words what the job does with the lock
      ("records the trailer", "runs the level tests", "checks the build's output"): the Locks
      tab shows it beside the job holding or waiting for the lock.
  agentctl loop restart "<name>"
      Asks for a fresh session to take this loop over once the run is done: for a conversation
      grown too long or muddled. Write what the next session needs to the loop's files first.
  agentctl loop comment "<loop name or id>" "<text>" [--game <name>]
      Leaves a comment on another loop, marked as from you (not the person). Its agent gets it
      at the loop's next run and answers with loop reply; the answer comes back into your
      session as a message, so carry on meanwhile.
  agentctl loop new "<name>" --on <PC> --asked [--game <name>] [--every 20m] [--goal "<line>"] [--lead]
                  [--model <model>] [--effort <level>] (--instructions "<Markdown>" | --instructions-file <file>)
      Only when the person asked you for a new loop, in their own words: it's made with these
      instructions and its session opens on that PC (one with messages on) at its next
      heartbeat, as if they made it on the Loops tab, which shows it as made by you. --lead: its
      first run makes it the project's lead loop.
  agentctl loop set "<name>" [--every <cadence>] [--tagline "<line>"] [--lead | --no-lead] [--asked]
                  [--instructions "<Markdown>"] [--instructions-file <file>] [--game <name>]
      Changes the loop's instructions, or says the cadence it runs at now (after rescheduling
      it, such as when the person set another one). A cadence the person set stays theirs:
      --every confirms it, and any other value is refused.
      --tagline: the line under the loop's name on the Loops tab, written for the person: what
      the loop works on and what they get from it, in plain words (at most ${LOOP_SUMMARY_LENGTH} characters).
      It shows as your proposal until the person keeps it. A tagline the person set stays theirs.
      --lead (with --asked): the person asked for this loop to be the project's lead loop: it
      gives every task an owner, hands work to the other loops, and doesn't build. One per
      project; --no-lead makes it a loop like the others.
      --asked: the person asked you for this cadence, tagline or lead, in their own words. It
      becomes theirs, as if they set it on the Loops tab (and the loop's own session is told to
      reschedule). Never for the interval in a loop's own prompt, skill or schedule.
  agentctl loop reply "<name>" <comment id> "<answer>" [--game <name>]
      Answers one of the person's comments on the loop.
  agentctl loop review "<name>" <review id> --start | --file <answer.json> [--game <name>]
      A review the person asked of the loop: --start says you've begun, --file sends the answer
      (JSON, in the shape the review's message shows).
  agentctl loop titles [--file <titles.json>]
      Review suggestions waiting on the person with no short title, as JSON. --file sends titles
      for them (about 5 words each): [{"loop","review","index","title"}].
  agentctl loop queue "<loop>" <key> <key> <key> [--game <name>]
  agentctl loop queue "<loop>" --clear | agentctl loop queue "<loop>"
      The tasks queued for a loop, in the order to do them (at most 3): its runs are told them
      and work them first to last. A project's lead keeps every loop's queue full: its tasks in
      progress first, then by priority. It replaces what was queued; a task with no owner becomes
      the loop's, and a task leaves the queue it was in. With no keys it shows the queue.
  agentctl loop list [--game <name>] [--json]
      Lists the loops, with their cadence, last run, and today's runs (how many were idle). With
      --game it's a lead's view of that project: the open tasks each loop owns (by the task's
      "Loop:" line), its queue and the tasks it could queue next, the tasks with no owner, and
      owners that are none of its loops.
  agentctl blocker ...        The old name for feedback ask (--details, --screenshot still work).
  agentctl perf [--game <name>] [--machine <name or nickname>] [--scene <scene>]
               [--status running|ended|crashed|lost] [--tests] [--days <n>] [--limit <n>] [--json]
      Lists the performance sessions games have sent, newest first, one line a session.
      Test runs are hidden unless --tests.
  agentctl perf <sessionId>   Prints one session as JSON: its totals, worst hitches, errors and samples.
  agentctl crashes [--game <name>] [--machine <name or nickname>] [--tests] [--days <n>] [--limit <n>] [--json]
      Lists the crashes games have reported, newest first.
  agentctl crashes <id> [--json]
      Shows one crash: reason, breadcrumbs, callstack, end of the log, and what the person was doing.
  agentctl test               Sends a test report and prints the answer.
  agentctl doctor             Shows the config, hooks, heartbeat, sessions and recent errors.
  agentctl changes [--since <version>]
                              Prints only what changed in the instructions after the version you
                              knew (default: the one this PC had before its last update).
  agentctl hook               (used by the hooks) Reads one hook event from stdin.
  agentctl sub-calls <limit>  (used by the hook of a loop with a limit on its sub-agents)
  agentctl daemon             (started by the hooks) Runs the heartbeat.

Exit codes: 0 done, 1 bad usage, 2 not set up, 3 session not found, 4 Agent Manager Delux refused or
unreachable, 5 uncommitted changes (done), 6 the feedback request is still unanswered after --wait, 7 a file didn't attach to a feedback request.`;

class NotFoundError extends Error {}

function scriptPath(): string {
  return resolve(process.argv[1] ?? paths.script());
}

// ---- hook ----

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

const COALESCE_MS = 2000;

/** Sends one report, combining rapid activity updates: the latest one in each 2 s window goes out. */
async function deliver(config: Config, sessionId: string, planned: PlannedReport, timeoutMs: number) {
  const { report } = planned;
  const state = readSendState(sessionId, report.agentId);
  const wait = state.lastSentAt + COALESCE_MS - Date.now();
  if (planned.coalesce && wait > 0) {
    const seq = `${process.pid}-${Date.now()}`;
    writeSendState(sessionId, report.agentId, { ...state, pendingSeq: seq });
    await new Promise((r) => setTimeout(r, wait));
    if (readSendState(sessionId, report.agentId).pendingSeq !== seq) return; // a newer update will go instead
  }
  writeSendState(sessionId, report.agentId, { lastSentAt: Date.now(), pendingSeq: '' });
  await post(config, '/report', report, timeoutMs);
}

/**
 * Claude Code's status line: the model and the subscription's 5-hour and weekly use, kept beside
 * the session's record for the heartbeat to send (limits.ts). Quick, and never fails: at worst it
 * shows nothing.
 */
async function statusLineCommand() {
  try {
    const input = JSON.parse(await readStdin()) as StatusLineInput;
    const subscription = subscriptionFromEnv();
    keepLimits(input, subscription);
    process.stdout.write(statusLineText(input, subscription));
  } catch {
    // Nothing to show.
  }
}

async function hookCommand() {
  // A session agentctl started itself (a loop's reviewer) is not an agent to show: its hooks say nothing.
  if (process.env.AGENT_MANAGER_QUIET === '1') return;
  const raw = await readStdin();
  let input: HookInput;
  try {
    input = JSON.parse(raw) as HookInput;
  } catch {
    logLine(`hook: stdin was not JSON: ${raw.slice(0, 200)}`);
    return;
  }
  if (!input.session_id || !input.hook_event_name) {
    logLine('hook: stdin had no session_id or hook_event_name');
    return;
  }
  // A request stopped at a usage limit: its subscription is full, for failover to move its loops.
  if (input.hook_event_name === 'StopFailure' && input.error === 'rate_limit') markLimitHit(input.session_id, subscriptionFromEnv());
  const config = loadConfig();
  const existing = readSession(input.session_id);
  if (input.hook_event_name === PERMIT_EVENT) {
    await permitCommand(input, config, existing);
    return;
  }
  clearPermits(input.session_id, input.hook_event_name);
  const plan = planHook(input, existing, input.hook_event_name === 'SessionEnd' ? listSubagents(input.session_id) : [], {
    machine: config.machine,
    now: new Date(),
    claudePid: process.ppid || null,
    entrypoint: process.env.CLAUDE_CODE_ENTRYPOINT,
    launch: process.env.AGENT_MANAGER_LAUNCH,
    project: projectName,
    branch: (cwd) => {
      const root = findRepoRoot(cwd);
      return root ? readBranch(root) : null;
    },
    head: (cwd) => {
      const root = findRepoRoot(cwd);
      return root ? readHead(root) : null;
    },
    commit: (cwd, transcriptPath, since) => {
      const root = findRepoRoot(cwd);
      return root ? ownCommitInfo(root, readCommitsMade(transcriptPath), since) : null;
    },
    transcript: readTranscript,
    usage: readUsage,
    instructionsTokens,
    context: readContext(input.session_id),
    sendPrompts: config.prompts !== false,
  });

  if (plan.sessionChanged) writeSession(plan.session);
  if (plan.context) writeContext(input.session_id, plan.context);
  if (plan.subagentStart) addSubagent(input.session_id, plan.subagentStart);
  if (plan.subagentStop) removeSubagent(input.session_id, plan.subagentStop);
  syncInbox(config, input.session_id, input.hook_event_name, input.permission_mode);
  if (input.hook_event_name === 'SessionStart' && process.env.CLAUDE_ENV_FILE) {
    // Lets `agentctl status` find its session quickly in bash; it falls back to the process tree.
    appendFileSync(process.env.CLAUDE_ENV_FILE, `export AGENT_MANAGER_SESSION=${input.session_id}\n`);
  }
  if (plan.ensureDaemon) ensureDaemon(scriptPath());
  // The Connectors tab: what Claude Code here has, sent when it changed (connectorsCmd.ts).
  if (input.hook_event_name === 'SessionStart' && input.source !== 'compact') scanConnectorsInBackground(plan.session.cwd, input.session_id);
  // The Artifacts tab: this PC's older transcripts, once (artifacts.ts).
  if (input.hook_event_name === 'SessionStart' && !artifactsScanned()) scanArtifactsInBackground();
  // Finished work or a run's end, reported without agentctl done or loop end: what they'd sync.
  if (plan.syncTasks) syncTasksInBackground(plan.session.cwd, input.session_id);
  // Test runs: their output goes up apart from the report, then the repo's tests are catalogued.
  if (plan.testLogs?.length) {
    spoolTestLogs(plan.testLogs);
    syncTestsInBackground(plan.session.cwd, input.session_id);
  }
  // What a SessionStart hook prints goes into the session's context: after a compaction, a loop's
  // session is reminded of the step summaries tend to drop.
  const reminder = input.hook_event_name === 'SessionStart' && input.source === 'compact' ? compactLoopReminder(readContext(input.session_id), new Date()) : null;
  if (reminder) process.stdout.write(`${reminder}
`);

  // SessionEnd runs in the foreground with a short budget; the heartbeat catches a missed one.
  const timeoutMs = input.hook_event_name === 'SessionEnd' ? 1500 : 5000;
  const results = await Promise.allSettled(plan.reports.map((r) => deliver(config, input.session_id, r, timeoutMs)));
  for (const r of results) {
    if (r.status === 'rejected') logLine(`hook ${input.hook_event_name}: ${(r.reason as Error).message}`);
  }
}

/**
 * The PermissionRequest hook (permit.ts): tells the manager what the session is asking, then holds
 * on for the owner's decision and prints it. Printing nothing leaves it to Claude Code's own prompt.
 */
async function permitCommand(input: HookInput, config: Config, session: SessionRecord | null) {
  if (!config.approvals || !session || session.endedAt) return;
  // A session that skips prompts has none to resolve; a headless run would stall waiting here.
  if (input.permission_mode === 'bypassPermissions' || process.env.CLAUDE_CODE_ENTRYPOINT?.startsWith('sdk')) return;
  const sid = input.session_id;
  const at = new Date().toISOString();
  const ask = permissionAsk(input, randomUUID(), at);
  writePermit(sid, { id: ask.id, pid: process.pid, at, tool: ask.tool });
  const startedAt = Date.now();
  let gaveUp = false;
  try {
    ensureDaemon(scriptPath());
    const report: ReportInput = {
      agentId: session.agentId,
      kind: 'claude-code',
      machine: config.machine,
      name: session.name,
      project: session.project,
      instructionsVersion: INSTRUCTIONS_VERSION,
      at,
      state: 'waiting',
      activity: ask.questions ? 'Asking you a question' : `Needs your permission: ${ask.summary}`,
      permission: ask,
    };
    await post(config, '/report', report);
    writeSendState(sid, session.agentId, { lastSentAt: Date.now(), pendingSeq: '' });
    const decision = await waitForDecision(sid, ask.id, { parentPid: process.ppid || null });
    if (!decision) {
      gaveUp = Date.now() - startedAt >= PERMIT_WAIT_MS;
      return;
    }
    logLine(`permit: ${ask.tool} ${decision.behavior === 'allow' ? 'approved' : 'denied'} from Agent Manager Delux`);
    await new Promise<void>((done) => process.stdout.write(`${JSON.stringify(decisionOutput(input, decision))}\n`, () => done()));
  } finally {
    if (gaveUp) expirePermit(sid, ask.id);
    else removePermit(sid, ask.id);
  }
}

// ---- status ----

/** The calling session: AGENT_MANAGER_SESSION, or the live session whose Claude Code process is above us. */
function findCallingSession() {
  const fromEnv = process.env.AGENT_MANAGER_SESSION;
  if (fromEnv) {
    const s = readSession(fromEnv);
    if (s) return s;
  }
  const chain = ancestors();
  const candidates = listSessions()
    .filter((s) => !s.endedAt && s.pid !== null && chain.includes(s.pid))
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  if (!candidates[0]) {
    throw new NotFoundError(
      'Could not tell which Claude Code session is calling. Run this from a Claude Code shell after agentctl install, or set AGENT_MANAGER_SESSION.',
    );
  }
  return candidates[0];
}

type SessionFields = Pick<ReportInput, 'activity' | 'story' | 'storySet' | 'task' | 'state' | 'result' | 'workType' | 'loop'>;

/** Sends one report for the calling session, carrying just `fields`. */
async function reportForSession(s: ReturnType<typeof findCallingSession>, fields: SessionFields): Promise<ReportResponse> {
  const config = loadConfig();
  const loop = readContext(s.sessionId).loop?.id;
  const report: ReportInput = {
    agentId: s.agentId,
    kind: 'claude-code',
    machine: config.machine,
    name: s.name,
    project: s.project,
    instructionsVersion: INSTRUCTIONS_VERSION,
    at: new Date().toISOString(),
    // During a run of a loop, what the session reports counts for the loop.
    ...(loop ? { loop } : {}),
    ...fields,
  };
  const res = await post<ReportResponse>(config, '/report', report);
  writeSendState(s.sessionId, s.agentId, { lastSentAt: Date.now(), pendingSeq: '' });
  return res;
}

async function statusCommand(positional: string[], flags: Record<string, string>) {
  const text = positional.join(' ').trim();
  if (!text) throw new UsageError('Usage: agentctl status "<what you are working on>" [--state working|waiting|idle]');
  const state = flags.state as ReportedState | undefined;
  if (state && !(REPORTED_STATES as readonly string[]).includes(state)) {
    throw new UsageError(`--state must be one of ${REPORTED_STATES.join(', ')}`);
  }
  const s = findCallingSession();
  const res = await reportForSession(s, { activity: text, ...(state ? { state } : {}) });
  console.log(`Activity set for ${s.name}: ${res.agentUrl}`);
}

/** `agentctl story` and `agentctl task`: pin a value the hooks then keep sending (context.ts). */
async function pinCommand(field: 'story' | 'task', positional: string[], flags: Record<string, string>) {
  const clear = 'clear' in flags;
  const text = positional.join(' ').trim();
  const workType = field === 'story' && 'type' in flags ? workTypeFlag(flags.type) : undefined;
  if (!text && !clear && !workType) {
    throw new UsageError(`Usage: agentctl ${field} "<text>"${field === 'story' ? ' [--type <kind of work>]' : ''} | agentctl ${field} --clear`);
  }
  const s = findCallingSession();
  let context: SessionContext = readContext(s.sessionId);
  if (text || clear) context = { ...context, [field]: clear ? undefined : text };
  if (workType) context = { ...context, workType };
  writeContext(s.sessionId, context);
  // A cleared story goes back to the worked-out one at the next hook event.
  const value = clear ? (field === 'task' ? (context.todo ?? null) : undefined) : text || undefined;
  if (value === undefined && !workType) {
    console.log(`Story cleared for ${s.name}; the next update works it out again.`);
    return;
  }
  const res = await reportForSession(s, {
    ...(value !== undefined ? { [field]: value } : {}),
    // Named now, so the loop run it's in is credited with its task even when it's the same story.
    ...(field === 'story' && value ? { storySet: true } : {}),
    ...(workType ? { workType } : {}),
  });
  const what = value !== undefined ? `${field === 'story' ? 'Story' : 'Task'} ${value ? 'set' : 'cleared'}` : 'Work type set';
  console.log(`${what} for ${s.name}${workType ? ` (${workType})` : ''}: ${res.agentUrl}`);
  if (res.relatedNote) console.log(`\n${res.relatedNote}`);
}

function workTypeFlag(value: string | undefined): WorkType {
  if (!value || !(WORK_TYPES as readonly string[]).includes(value)) {
    throw new UsageError(`--type must be one of ${WORK_TYPES.join(', ')}`);
  }
  return value as WorkType;
}

class UncommittedError extends Error {}

/** `agentctl done`: the report of finished work, linked to the commit it made. */
async function doneCommand(positional: string[], flags: Record<string, string>, lists: Record<string, string[]>) {
  let text = positional.join(' ').trim();
  if (text === '-') text = (await readStdin()).trim();
  if (!text) throw new UsageError('Usage: agentctl done "<what you did>" [--check "<what the person should see>"]... [--title "<name>"]');
  const s = findCallingSession();
  const context = readContext(s.sessionId);
  const root = findRepoRoot(s.cwd);

  if (root && !('uncommitted' in flags) && hasUncommittedChanges(root)) {
    throw new UncommittedError('There are uncommitted changes. Commit the work first (the report links to the commit), or pass --uncommitted.');
  }
  const head = root ? readHead(root) : null;
  // Only a commit made during this request belongs to this report: HEAD moved, and this request ran
  // a command that may commit (in a checkout shared with other agents, HEAD moves for theirs too).
  const madeNow = head !== null && head !== context.headAtPrompt && Boolean(context.committing);
  // And HEAD may still be another agent's commit: only one this request's own git printed is named.
  const commit = root && madeNow ? ownCommitInfo(root, readCommitsMade(context.usagePath), context.headAtPrompt) : null;
  const given = flags.title?.trim() || commit?.subject;
  if (!given) throw new UsageError('No commit of this request to take a title from: commit first (without -q: it is found by the "[main 1a2b3c4] ..." line git prints), or pass --title "<name>"');

  // Checks can also come as a "How to check" list at the end of the summary.
  const split = splitChecks(text);
  // A title that's only the loop's or session's name says nothing: its summary's first line is the title.
  const title = reportTitle(given, split.summary || text, [s.name, context.loop?.name]);
  if (title !== given) console.log(`Note: "${given}" is the loop's or session's name, so the report goes by its summary's first line. Title the report with what was finished, such as the task's key and what was done.`);
  const checks = [...(lists.check ?? []), ...split.checks];
  const res = await reportForSession(s, {
    result: {
      title,
      summary: split.summary || text,
      checks,
      commit: commit?.sha ?? null,
      commitUrl: commit?.url ?? null,
      branch: commit?.branch ?? (root ? readBranch(root) : null),
      pushed: commit ? commit.pushed : null,
    },
  });
  writeContext(s.sessionId, { ...readContext(s.sessionId), ...(head ? { headAtPrompt: head } : {}), reported: true, committing: undefined });
  console.log(`Reported "${title}" for ${s.name}: ${res.agentUrl}`);
  syncTasksInBackground(s.cwd, s.sessionId);
  if (commit && !commit.pushed) console.log('The commit is not pushed yet: its link works once it is.');
  if (!commit && !('uncommitted' in flags)) console.log('No commit of this request was found, so the report has no commit link. One is found by the "[main 1a2b3c4] ..." line git commit prints: leave it in the output (no -q).');
}

// ---- feedback ----

class StillOpenError extends Error {}
/** The request went out, but some files didn't attach. */
class NotAttachedError extends Error {}

const FEEDBACK_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const WAIT_POLL_MS = 5000;
const FILE_FLAGS = ['image', 'screenshot', 'video', 'audio', 'file'];

function waitSeconds(flags: Record<string, string>): number | null {
  if (!('wait' in flags)) return null;
  const n = Number(flags.wait);
  if (!Number.isFinite(n) || n < 0 || n > 86_400) throw new UsageError('--wait takes a number of seconds, such as --wait 540');
  return n;
}

function feedbackIdArg(value: string | undefined, usage: string): string {
  if (!value || !FEEDBACK_ID.test(value)) throw new UsageError(usage);
  return value;
}

/** Saves the files the person attached to their answer into `dir`, and says where. */
async function saveAnswerFiles(config: Config, f: FeedbackDetailResponse['feedback'], dir: string): Promise<string[]> {
  const files = f.answerMedia ?? [];
  if (files.length === 0) return [];
  mkdirSync(dir, { recursive: true });
  const saved: string[] = [];
  for (const m of files) {
    const bytes = await getFile(config, `/feedback/media?${new URLSearchParams({ id: f.id, media: m.id })}`);
    // Never a path from the server: just the name, with a prefix if it's taken.
    const base = (m.name ?? `${m.id}`).replace(/[\\/:*?"<>|]/g, '_');
    let path = resolve(dir, base);
    if (existsSync(path)) path = resolve(dir, `${m.id.slice(0, 8)}-${base}`);
    writeFileSync(path, bytes);
    saved.push(path);
  }
  return saved;
}

/** Prints the request, waiting up to `seconds` for an answer first. Throws StillOpenError if there's none. */
async function showFeedback(config: Config, id: string, seconds: number | null, flags: Record<string, string> = {}) {
  const deadline = Date.now() + (seconds ?? 0) * 1000;
  for (;;) {
    const { feedback } = await get<FeedbackDetailResponse>(config, `/feedback/item?${new URLSearchParams({ id })}`);
    if (feedback.status !== 'open' || Date.now() + WAIT_POLL_MS > deadline) {
      const saved = flags.save ? await saveAnswerFiles(config, feedback, flags.save) : [];
      if ('json' in flags) {
        console.log(JSON.stringify({ ...feedback, answered: feedback.status !== 'open', saved }, null, 2));
      } else {
        console.log(describeFeedback(feedback, AGENTCTL_COMMAND));
        if (saved.length) console.log(`Saved: ${saved.join(', ')}`);
      }
      if (feedback.status === 'open' && seconds !== null) {
        throw new StillOpenError(`Still unanswered after ${seconds} s. Check again with: agentctl feedback ${id} --wait <seconds>`);
      }
      return;
    }
    await new Promise((r) => setTimeout(r, WAIT_POLL_MS));
  }
}

function readFormFile(path: string): string {
  if (!existsSync(path)) throw new UsageError(`No form at ${path}`);
  return readFileSync(path, 'utf8');
}

/** --caption "<file>=<text>", any number of times. */
function captionsFrom(values: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const v of values) {
    const at = v.indexOf('=');
    if (at <= 0) throw new UsageError('--caption takes "<file name>=<caption>", such as --caption "gold.png=Gold teeth, from the front"');
    out[basename(v.slice(0, at).trim().replace(/\\/g, '/'))] = v.slice(at + 1).trim();
  }
  return out;
}

/** `agentctl feedback ask` (and the old `agentctl blocker`): asks, with files and questions. */
async function askFeedback(args: ParsedArgs, legacy: boolean) {
  const { positional, flags, ordered, lists } = args;
  const json = 'json' in flags;
  const wait = waitSeconds(flags);
  const title = positional.join(' ').trim();
  if (!title) {
    throw new UsageError('Usage: agentctl feedback ask "<title>" [--body "<Markdown>"] [--image <file>] [--choice "<question>|<recommended>*|<other>"] ... (see agentctl help)');
  }
  let body = (flags.body ?? flags.details)?.trim() ?? null;
  if (body === '-') body = (await readStdin()).trim();

  // Read every file before asking, so nothing goes out with a hole in it.
  const paths = ordered.filter((o) => FILE_FLAGS.includes(o.name)).map((o) => resolve(o.value));
  let questions: Record<string, unknown>[] = ordered
    .filter((o) => (QUESTION_FLAGS as readonly string[]).includes(o.name))
    .map((o) => questionFromFlag(o.name as QuestionFlag, o.value));
  const formFiles: string[] = [];
  if (flags.form) {
    if (questions.length) throw new UsageError('Give the questions with --form or with question flags, not both');
    const text = flags.form === '-' ? await readStdin() : readFormFile(flags.form);
    const form = readForm(text, flags.form === '-' ? null : flags.form, paths.map((p) => basename(p)));
    questions = form.questions;
    formFiles.push(...form.files);
    if (!body && form.body) body = form.body;
  }
  const files: FeedbackFile[] = [...new Set([...paths, ...formFiles])].map(readFeedbackFile);
  if ('screen' in flags) files.push(captureScreen());
  const captions = captionsFrom(lists.caption ?? []);

  const s = findCallingSession();
  const config = loadConfig();
  const follows = flags.follows ? feedbackIdArg(flags.follows, '--follows takes the id of the earlier request') : null;
  const supersedes = flags.supersedes ? feedbackIdArg(flags.supersedes, '--supersedes takes the id of the request this one replaces') : null;
  const res = await post<FeedbackCreateResponse>(config, '/feedback', {
    agentId: s.agentId,
    title,
    body: body || null,
    questions,
    follows,
    supersedes,
    group: flags.group?.trim() || null,
    captions,
    expectFiles: files.length,
    ...(flags.task?.trim() ? { task: flags.task.trim(), ...(flags.game?.trim() ? { taskProject: flags.game.trim() } : {}) } : {}),
  });
  const id = res.stored.id;
  const attached: string[] = [];
  const missed: string[] = [];
  for (const f of files) {
    const path = `/feedback/media?${new URLSearchParams({ id, name: f.name })}`;
    let error: Error | null = null;
    // One retry: uploads are big, and a blip shouldn't leave a hole.
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        await postFile<{ stored: FeedbackMedia }>(config, path, f.bytes, f.contentType);
        error = null;
        break;
      } catch (e) {
        error = e as Error;
      }
    }
    if (error) missed.push(`${f.name}: ${error.message}`);
    else attached.push(f.name);
  }
  // Alerts and emails wait for the files; send them now in any case.
  if (files.length) await post(config, '/feedback/ready', { id }).catch(() => {});

  // The option each choice recommends, as the person sees it: a wrong one shows up here.
  const recommendedLabel = (q: FeedbackQuestion) => (q.type === 'choice' && q.recommended ? q.options.find((o) => o.id === q.recommended)?.label : undefined);
  if (json) {
    const qs = res.stored.questions.map((q) => {
      const recommended = recommendedLabel(q);
      return { id: q.id, type: q.type, ...(recommended ? { recommended } : {}) };
    });
    console.log(JSON.stringify({ id, url: res.feedbackUrl, questions: qs, attached, notAttached: missed }));
  } else {
    console.log(`Feedback requested for ${s.name}: ${res.feedbackUrl}`);
    console.log(`Id: ${id}`);
    if (res.stored.questions.length) console.log(`Questions: ${res.stored.questions.map((q) => `${q.id} (${q.type})`).join(', ')}`);
    for (const q of res.stored.questions) {
      const recommended = recommendedLabel(q);
      if (recommended) console.log(`Recommended in ${q.id}: ${recommended}`);
    }
    if (attached.length) console.log(`Attached: ${attached.join(', ')}`);
    for (const m of missed) console.log(`Not attached: ${m}`);
    for (const w of res.warnings) console.log(`Note: ${w}`);
    if (legacy) console.log('agentctl blocker is now agentctl feedback ask; it works the same.');
  }
  if (missed.length) {
    throw new NotAttachedError(
      `${missed.length} file(s) didn't attach, so the request is missing them. Ask again with --supersedes ${id} once they're fixed.`,
    );
  }
  if (wait === null) {
    if (!json) console.log(`Don't wait on it: carry on with your default. Read the answer with: agentctl feedback ${id} (add --wait <seconds> to wait)`);
    return;
  }
  await showFeedback(config, id, wait, flags);
}

/** `agentctl feedback status <id> <status> [--note]`: says what the agent is doing with the answer. */
async function feedbackStatusCommand(positional: string[], flags: Record<string, string>) {
  const usage = `Usage: agentctl feedback status <id> ${FEEDBACK_AGENT_STATUSES.filter((x) => x !== 'viewed').join('|')} [--note "<text>"] (filed takes --task <key> [--game <name>])`;
  const id = feedbackIdArg(positional[0], usage);
  const status = positional[1];
  if (!status || !(FEEDBACK_AGENT_STATUSES as readonly string[]).includes(status)) throw new UsageError(usage);
  const task = flags.task?.trim() || null;
  if (status === 'filed' && !task) throw new UsageError(`filed needs the task it went onto: agentctl feedback status ${id} filed --task <key, such as T-12> [--game <name>]`);
  if (task && status !== 'filed') throw new UsageError('--task goes with filed');
  const note = [flags.note, ...positional.slice(2)].filter(Boolean).join(' ').trim() || null;
  const res = await post<{ stored: FeedbackDetailResponse['feedback'] }>(loadConfig(), '/feedback/status', {
    id,
    status,
    note,
    ...(task ? { task, ...(flags.game ? { project: flags.game } : {}) } : {}),
  });
  if ('json' in flags) {
    console.log(JSON.stringify({ id, status: res.stored.status, tasks: (res.stored.tasks ?? []).map((t) => t.key) }));
    return;
  }
  const filedAs = res.stored.tasks?.length ? ` (${res.stored.tasks.map((t) => t.key).join(', ')})` : '';
  console.log(`"${res.stored.title}" is now: ${feedbackStatusLabel(res.stored)}${filedAs}.`);
  if (status === 'followup' && !res.stored.followedBy) {
    console.log(`Ask the follow-up questions with: agentctl feedback ask "<title>" --follows ${id} ...`);
  }
}

/** `agentctl feedback link-tasks`: links playtest notes to the tasks that cite them, for tasks saved before that was done. */
async function feedbackLinkTasksCommand(flags: Record<string, string>) {
  // It reads every note and task, and may add tasks: longer than a usual call.
  const res = await post<FeedbackLinkTasksResponse>(loadConfig(), '/feedback/link-tasks', {}, 120_000);
  if ('json' in flags) {
    console.log(JSON.stringify(res));
    return;
  }
  const existing = res.existing ? ` ${res.existing} link(s) found to a task that was there before its note (Task already exists).` : '';
  const made = res.made ? ` Gave ${res.made} note(s) still being worked on the task they lacked.` : '';
  console.log(`Read ${res.tasks} tasks for ${res.notes} playtest notes: linked ${res.linked} note(s) to their tasks, ${res.filed} of them now Filed as task.${existing}${made}`);
}

/** `agentctl feedback list`: this PC's requests that aren't closed, and what each needs next. */
async function feedbackListCommand(flags: Record<string, string>) {
  const { feedback } = await get<FeedbackInboxResponse>(loadConfig(), '/feedback/inbox');
  const mine = flags.group ? feedback.filter((f) => f.group === flags.group) : feedback;
  if ('json' in flags) {
    console.log(
      JSON.stringify(
        mine.map((f) => ({
          id: f.id,
          title: f.title,
          project: f.project,
          group: f.group ?? null,
          status: f.status,
          answered: f.status !== 'open',
          viewed: f.history.some((h) => h.status === 'viewed'),
          updatedAt: f.updatedAt,
        })),
        null,
        2,
      ),
    );
    return;
  }
  if (mine.length === 0) {
    console.log('No feedback requests in progress from this PC.');
    return;
  }
  for (const f of mine) {
    const next =
      f.status === 'open'
        ? 'waiting on the person'
        : f.status === 'sent' || f.status === 'dismissed'
          ? `answered: read it with agentctl feedback ${f.id}`
          : `update it with agentctl feedback status ${f.id} <status>`;
    const group = f.group ? ` [${f.group}]` : '';
    console.log(`${f.id}  ${feedbackStatusLabel(f).padEnd(19)}  ${f.project ?? f.agentName}${group}: ${f.title}  (${next})`);
  }
}

async function feedbackCommand(args: ParsedArgs) {
  const [sub, ...rest] = args.positional;
  if (sub === 'ask') return askFeedback({ ...args, positional: rest }, false);
  if (sub === 'status') return feedbackStatusCommand(rest, args.flags);
  if (sub === 'list') return feedbackListCommand(args.flags);
  if (sub === 'link-tasks') return feedbackLinkTasksCommand(args.flags);
  if (sub && FEEDBACK_ID.test(sub) && rest.length === 0) return showFeedback(loadConfig(), sub, waitSeconds(args.flags), args.flags);
  throw new UsageError('Usage: agentctl feedback ask "<title>" ... | feedback <id> [--wait <seconds>] [--save <folder>] | feedback status <id> <status> | feedback list');
}

/** `agentctl blocker`: the old name. "<text>" asks; "<id>" reads. */
async function blockerCommand(args: ParsedArgs) {
  const [first] = args.positional;
  if (args.positional.length === 1 && first && FEEDBACK_ID.test(first)) {
    return showFeedback(loadConfig(), first, waitSeconds(args.flags), args.flags);
  }
  return askFeedback(args, true);
}

// ---- loops ----

/**
 * The loop a job is for: an id or name given (a queue script outside any session gives one), or else
 * the run open in the calling session.
 */
async function jobLoop(config: Config, given: string | undefined, project: string | undefined): Promise<string> {
  const wanted = given?.trim();
  if (wanted && /^[0-9a-f]{32}$/.test(wanted)) return wanted;
  if (wanted) {
    const { loops } = await get<LoopsResponse>(config, '/loops');
    const named = loops.filter((l) => l.name.toLowerCase() === wanted.toLowerCase() && (!project || (l.project ?? '').toLowerCase() === project.toLowerCase()));
    // The same name in one project on several PCs or agents: the one that ran last.
    named.sort((a, b) => (b.lastRunAt ?? '').localeCompare(a.lastRunAt ?? ''));
    if (named.length === 0) throw new UsageError(`No loop named "${wanted}"${project ? ` in ${project}` : ''}: see agentctl loop list`);
    const projects = new Set(named.map((l) => l.project ?? ''));
    if (projects.size > 1) throw new UsageError(`Loops named "${wanted}" are in ${[...projects].join(', ')}: add --game <name>, or give the loop id`);
    return named[0]!.id;
  }
  let session: ReturnType<typeof findCallingSession> | null = null;
  try {
    session = findCallingSession();
  } catch {
    session = null;
  }
  // The run open in the session, or the one it (or a sub-agent of it) carries on from after it ended.
  const context = session ? readContext(session.sessionId) : null;
  const open = context ? (context.loop ?? loopAfterRun(context) ?? undefined) : undefined;
  if (!open) throw new UsageError('No run of a loop is open here: give the loop with --loop "<loop name>" (and --game <name>) or --loop <loop id>, or set AGENT_MANAGER_LOOP');
  return open.id;
}

/**
 * What `loop run` says about the loop's purpose, the person's (loopPurpose). Its instructions are
 * the agent's to write, and a loop's own agent moved duties into them that the person never asked
 * for, so the run is told to keep to the purpose and to ask before taking on more.
 */
/**
 * What `loop run` says while the loop has no tagline: neither the person's nor its agent's. The one
 * the card shows then is cut from the instructions, which are written for the agent and read badly.
 */
function taglineNotice(quoted: string): string {
  return (
    `This loop has no tagline: the line under its name on the Loops tab that tells the person what it does. The card shows a sentence cut from its instructions, ` +
    `which are written for you, not for them. Write one for them in this run:\n  agentctl loop set ${quoted} --tagline "<line>"\n` +
    `One or two short sentences, at most ${LOOP_SUMMARY_LENGTH} characters, in plain words: what the loop works on and what it makes or fixes, ` +
    `then how it goes about it or what the person sees from it. No file names, scripts, tools or steps. For example: ` +
    `"Adds new weapons one at a time, each playing differently. Balances the existing ones in between." ` +
    `It shows as your proposal until the person keeps it or writes their own.`
  );
}

function purposeNotice(purpose: string): string {
  return (
    `What the person says this loop is for:\n${purpose}\n` +
    `Keep its work to that. Work that doesn't fit it (another loop's job, an errand for one, a new kind of duty) isn't this loop's to take on: ` +
    `pass it to the loop it belongs to (agentctl loop comment) or ask the person on the Feedback tab. ` +
    `If the instructions below ask for work outside it, ask the person about that once on the Feedback tab, and keep to the instructions until they answer.`
  );
}

/** The statuses a loop named over its kept days, most time first, so its runs reuse them. */
function loopStatusesUsed(loop: Loop): string[] {
  const seconds: Record<string, number> = {};
  for (const d of Object.values(loop.days ?? {})) {
    for (const [raw, s] of Object.entries(d.statusSeconds)) {
      const name = standardLoopStatus(raw);
      if (name) seconds[name] = (seconds[name] ?? 0) + s;
    }
  }
  return Object.keys(seconds)
    .sort((a, b) => seconds[b]! - seconds[a]!)
    .slice(0, 8);
}

function cadenceArg(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const seconds = parseCadence(value);
  if (seconds === null) throw new UsageError(`--every takes how often the loop runs, from a minute to a week: 5m, 30m, 1h, 1d. "${value}" isn't one`);
  return seconds;
}

function instructionsArg(flags: Record<string, string>): string | undefined {
  if (flags['instructions-file']) {
    if (flags.instructions !== undefined) throw new UsageError('Give the instructions with --instructions or --instructions-file, not both');
    const path = resolve(flags['instructions-file']);
    if (!existsSync(path)) throw new UsageError(`No file at ${path}`);
    return readFileSync(path, 'utf8').trim() || undefined;
  }
  return flags.instructions?.trim() || undefined;
}

const loopStamp = (iso: string) => iso.slice(0, 16).replace('T', ' ');

/** A loop of a project by its name or the person's name for it (matched as task Loop: lines are): --game's, else the session's project. */
async function loopNamed(config: Config, name: string, project: string | undefined): Promise<LoopsResponse['loops'][number]> {
  const { loops } = await get<LoopsResponse>(config, '/loops');
  if (/^[0-9a-f]{32}$/.test(name.trim())) {
    const byId = loops.find((l) => l.id === name.trim());
    if (byId) return byId;
  }
  let game = project;
  if (!game) {
    try {
      game = findCallingSession().project ?? undefined;
    } catch {
      game = undefined;
    }
  }
  const words = loopWords(name);
  const named = loops.filter((l) => [l.name, l.title].some((n) => n?.trim() && loopWords(n) === words));
  const inGame = game ? named.filter((l) => (l.project ?? '').toLowerCase() === game!.toLowerCase()) : named;
  const pick = inGame.length ? inGame : named;
  const projects = new Set(pick.map((l) => l.project ?? ''));
  if (!pick.length) throw new UsageError(`No loop named "${name}"${game ? ` in ${game}` : ''}: agentctl loop list${game ? ` --game "${game}"` : ''} shows them`);
  if (projects.size > 1) throw new UsageError(`Loops named "${name}" are in ${[...projects].join(', ')}: add --game <name>`);
  return [...pick].sort((a, b) => (b.lastRunAt ?? '').localeCompare(a.lastRunAt ?? ''))[0]!;
}

/** "in progress, High: the title" */
function queuedLine(t: { status: string; title: string; priority?: string | null; staleHours?: number; waitsOn?: string[] }): string {
  const status = (TASK_STATUS_LABEL[t.status as keyof typeof TASK_STATUS_LABEL] ?? t.status) + (t.staleHours !== undefined ? `, not worked for ${t.staleHours}h` : '');
  const priority = t.priority && t.priority !== 'normal' ? `, ${TASK_PRIORITY_LABEL[t.priority as keyof typeof TASK_PRIORITY_LABEL] ?? t.priority}` : '';
  return `${status.toLowerCase()}${t.waitsOn?.length ? `, waits for ${t.waitsOn.join(' and ')}` : ''}${priority}: ${t.title.length > 90 ? `${t.title.slice(0, 89)}…` : t.title}`;
}

/** A loop's queue in loop list --game, and what it could queue next when it has places to fill (in progress first, then by priority). */
function queueLine(l: LoopsResponse['loops'][number], board: TasksResponse['tasks'], queuedKeys: ReadonlySet<string>): string {
  const at = Date.now();
  const queued = queuedTasks(l.queue, board, at);
  const open = LIMITS.loopQueue - queued.length;
  const now = queued.length ? queued.map((t) => `${t.key}${t.status === 'new' && !t.waitsOn ? '' : ` (${queuedStatus(t)})`}`).join(', ') : 'empty';
  const offTask = offQueueTask(l.runs.slice(0, 1), queued, board);
  const off = offTask ? `; its last run was on ${offTask.key}, outside its queue` : '';
  if (open <= 0) return `queue: ${now}${off}`;
  const next = queueCandidates(l, board, queuedKeys, at).slice(0, open + 2);
  const said = next.map((t) => {
    const stale = staleHours(t, at);
    const marks = [t.status === 'doing' ? (stale !== null ? `in progress, not worked for ${stale}h` : 'in progress') : '', t.priority && t.priority !== 'normal' ? TASK_PRIORITY_LABEL[t.priority] : ''].filter(Boolean);
    return `${t.key}${marks.length ? ` (${marks.join(', ')})` : ''}`;
  });
  return `queue: ${now}; ${open} to fill${said.length ? `, could take next: ${said.join(', ')}` : ', and it owns nothing else to queue'}${off}`;
}

async function loopCommand(args: ParsedArgs) {
  const { positional, flags } = args;
  const [verb, ...rest] = positional;
  const project = flags.game?.trim() || undefined;
  const usage = 'Usage: agentctl loop run "<name>" [--every 1h] [--status <name>] | loop status "<what it\'s doing now>" | loop end "<what this run did>" [--idle] [--status <name>] | loop set "<name>" ... | loop reply "<name>" <comment id> "<answer>" | loop review "<name>" <review id> --start | --file <answer.json> | loop list';

  // Started by the heartbeat for a review the person asked for: no session is calling.
  if (verb === 'review-run') {
    const [loop, review] = rest;
    if (!loop || !review || !flags.cwd) throw new UsageError('Usage: agentctl loop review-run <loop id> <review id> --cwd <folder> [--session <id>]');
    await runReview(loadConfig(), loop, review, flags.cwd, flags.session);
    return;
  }

  if (verb === 'list') {
    const config = loadConfig();
    const { loops } = await get<LoopsResponse>(config, '/loops');
    const mine = project ? loops.filter((l) => (l.project ?? '').toLowerCase() === project.toLowerCase()) : loops;
    if ('json' in flags) return console.log(JSON.stringify(mine, null, 2));
    if (mine.length === 0) return console.log(`No loops yet${project ? ` for ${project}` : ''}.`);
    // One project's list is a lead's view of it: who owns its open tasks, from the Tasks tab.
    let queues: ReturnType<typeof loopQueues> | null = null;
    let board: TasksResponse['tasks'] | null = null;
    if (project) {
      try {
        const { tasks } = await get<TasksResponse>(config, `/tasks?${new URLSearchParams({ project })}`);
        if (tasks.length) {
          queues = loopQueues(mine, tasks);
          board = tasks;
        }
      } catch {
        // No board for it: the loops alone.
      }
    }
    // Every task queued in the project: none is offered to another loop.
    const queuedKeys = new Set(mine.flatMap((l) => (l.queue ?? []).map((q) => q.key.toUpperCase())));
    const today = new Date().toISOString().slice(0, 10);
    for (const l of mine) {
      const by = l.cadenceBy === 'owner' ? ' (set by the person)' : l.cadenceBy === 'auto' ? ' (auto)' : '';
      const cadence = l.cadenceSeconds ? `every ${formatCadence(l.cadenceSeconds)}${by}` : 'no cadence given';
      // The name is what commands take; the person's name for it says what it's for.
      const theirs = l.title && l.title !== l.name ? ` (the person calls it "${l.title}")` : '';
      const day = l.days?.[today];
      const ranToday = day ? `  today ${day.runs} runs, ${day.idleRuns} idle` : '';
      const owns = queues ? `  tasks: ${formatQueue(queues.byLoop.get(l.name)!)}` : '';
      console.log(`${l.project ?? l.agentName}  "${l.name}"${theirs}${l.lead ? '  LEAD' : ''}  ${cadence}${l.paused ? '  PAUSED' : ''}  ${l.runCount} runs, last ${l.lastRunAt ? loopStamp(l.lastRunAt) : 'never'}${ranToday}${owns}`);
      if (board && !l.lead) console.log(`    ${queueLine(l, board, queuedKeys)}`);
    }
    if (queues) {
      const { unowned, strays } = queues;
      if (unowned.new + unowned.doing + unowned.blocked) console.log(`No owner: ${formatQueue(unowned)} (no "Loop:" line, or "none")`);
      const others = [...strays].sort((a, b) => b[1].new + b[1].doing + b[1].blocked - (a[1].new + a[1].doing + a[1].blocked));
      if (others.length) {
        const shown = others.slice(0, 8).map(([said, q]) => `"${said.length > 40 ? `${said.slice(0, 39)}…` : said}" ${formatQueue(q)}`);
        console.log(`Owners that are none of these loops: ${shown.join('; ')}${others.length > 8 ? `; and ${others.length - 8} more` : ''}`);
      }
    }
    return;
  }

  if (verb === 'queue') {
    const [name, ...given] = rest;
    if (!name?.trim()) throw new UsageError('Usage: agentctl loop queue "<loop>" <key> <key> <key> [--game <name>] | agentctl loop queue "<loop>" --clear | agentctl loop queue "<loop>"');
    const keys = given.flatMap((k) => k.split(/[\s,]+/)).filter(Boolean);
    const config = loadConfig();
    const loop = await loopNamed(config, name, project);
    if (!keys.length && !('clear' in flags)) {
      const { tasks } = await get<TasksResponse>(config, `/tasks?${new URLSearchParams({ project: loop.project ?? '' })}`);
      const queued = queuedTasks(loop.queue, tasks, Date.now());
      console.log(queued.length ? `Queue of "${loop.name}":\n${queued.map((t, i) => `  ${i + 1}. ${t.key}  ${queuedLine(t)}`).join('\n')}` : `Nothing is queued for "${loop.name}".`);
      return;
    }
    let agentId: string | undefined;
    try {
      agentId = findCallingSession().agentId;
    } catch {
      agentId = undefined;
    }
    const res = await post<LoopQueueResponse>(config, '/loops/queue', { loop: loop.id, keys, ...(agentId ? { agentId } : {}) });
    for (const w of res.warnings) console.log(`Note: ${w}`);
    console.log(
      res.tasks.length
        ? `Queue of "${res.stored.name}" (${res.tasks.length} of ${LIMITS.loopQueue}):\n${res.tasks.map((t, i) => `  ${i + 1}. ${t.key}  ${queuedLine(t)}`).join('\n')}`
        : `Queue of "${res.stored.name}" cleared.`,
    );
    return;
  }

  if (verb === 'run') {
    const name = rest.join(' ').trim();
    if (!name) throw new UsageError(usage);
    const cadenceSeconds = cadenceArg(flags.every);
    const instructions = instructionsArg(flags);
    const s = findCallingSession();
    const config = loadConfig();
    const res = await post<LoopRunResponse>(config, '/loops/run', {
      agentId: s.agentId,
      name,
      ...(project ? { project } : {}),
      ...(cadenceSeconds !== undefined ? { cadenceSeconds } : {}),
      ...(instructions ? { instructions } : {}),
      ...(flags.status?.trim() ? { status: flags.status.trim() } : {}),
      ...('wake' in flags ? { wake: true } : {}),
    });
    const loop = res.stored;
    // The session notes its run before anything is printed: a read cut short at its first line
    // (Select-Object -First 1, head -1) stops this process, and a run the session never noted gets
    // none of its reports (its tokens, finished work, statuses), so it stays open for hours.
    // The cadence in force, for the reminder after a compaction: the person's when they set one.
    const every = loop.cadenceSeconds ? cadenceFlag(loop.cadenceSeconds) : flags.every?.trim() || null;
    writeContext(s.sessionId, { ...readContext(s.sessionId), loop: { id: loop.id, name: loop.name }, loopRan: { id: loop.id, name: loop.name, every, at: new Date().toISOString() }, loopEnded: undefined });
    // Its account is at its cap with nowhere to move it: an error, and the run stops here.
    if (res.capped) {
      process.exitCode = 1;
      if ('json' in flags) return console.log(JSON.stringify({ id: loop.id, runId: res.runId, url: res.loopUrl, capped: res.capped, instructions: loop.instructions }));
      console.error(`Error: ${res.capped}`);
      return console.log(`Loop "${loop.name}", run ${loop.runCount}: ${res.loopUrl}\n\n${loop.instructions}`);
    }
    if ('json' in flags) {
      // The notes are also on stderr, stdout staying JSON: a script that wraps this and passes on
      // only the fields it knows (comments, paused) still shows them to the agent.
      for (const w of res.warnings) console.error(`Note: ${w}`);
      return console.log(
        JSON.stringify({
          id: loop.id,
          runId: res.runId,
          url: res.loopUrl,
          // Stopped with nothing to do goes as a pause: a script that wraps this knows to do nothing then.
          paused: loop.paused || Boolean(res.idleStopped),
          idleStopped: res.idleStopped ?? false,
          // Paused: a message comes when it's resumed, so stop its schedule instead of checking back.
          resumeMessage: res.resumeMessage ?? false,
          // The cadence in force, and who set it: the person's (owner) or auto's isn't the agent's to change.
          cadenceSeconds: loop.cadenceSeconds,
          cadenceBy: loop.cadenceBy ?? 'agent',
          // How long to wait before the next run: longer than the cadence while it's slowed down.
          nextRunSeconds: loopEverySeconds(loop),
          cadenceLate: res.cadenceLate ?? null,
          wantedCadenceSeconds: null,
          // What the person says the loop is for: keep its work to that (see the text output).
          title: loop.title ?? null,
          summary: loop.summary ?? null,
          // The tagline its agent proposed, until the person keeps it as summary.
          proposedSummary: loop.proposedSummary ?? null,
          purpose: loopPurpose(loop),
          instructions: loop.instructions,
          instructionsChanged: res.instructionsChanged,
          comments: res.comments,
          // The person's High and Extra high tasks to take first (the warnings say the same).
          urgentTasks: res.urgentTasks ?? null,
          // The tasks queued for it, in the order to do them (the warnings say the same).
          queue: res.queue ?? null,
          warnings: res.warnings,
        }),
      );
    }
    const quoted = `"${loop.name}"`;
    console.log(`Loop ${quoted}, run ${loop.runCount}: ${res.loopUrl}`);
    if (res.idleStopped) return console.log(`\n${loop.instructions}`);
    // The queue is printed as its own block, just above the instructions: it comes before them.
    const isQueue = (w: string) => w.startsWith('QUEUE:') || w.startsWith('Queues:');
    for (const w of res.warnings) if (!isQueue(w)) console.log(`Note: ${w}`);
    const queueBlock = loop.paused ? [] : res.warnings.filter(isQueue);
    if (loop.paused && res.resumeMessage) {
      console.log(`\nPAUSED: the person paused this loop. Do nothing this run. Stop its schedule now (cancel the cron job or wake-up that starts it) and don't check back: when the person resumes it, a message comes into this session. Keep the session open. End your reply with the line\n  Idle: Paused`);
    } else if (loop.paused) {
      console.log(`\nPAUSED: the person paused this loop. Do nothing this run: end your reply with the line\n  Idle: Paused\nand stop. While it's paused, run it every 30 minutes whatever its cadence, and go back to its own cadence on the first run that isn't paused.`);
    }
    // With no schedule while it's paused, there's no next run to time.
    if (!res.resumeMessage) console.log(`\n${cadenceNotice(loop, res.cadenceLate)}`);
    const fromPerson = res.comments.filter((c) => !c.byAgent);
    const fromAgents = res.comments.filter((c) => c.byAgent);
    if (fromPerson.length) {
      console.log(`\nComments from the person. Act on each (change the instructions if it changes what the loop does), then answer it:\n  agentctl loop reply ${quoted} <id> "<answer>"`);
      for (const c of fromPerson) console.log(`\n[${c.id}] ${loopStamp(c.at)} ${c.from}:\n${c.text}`);
    }
    if (fromAgents.length) {
      console.log(`\nComments from other agents (not the person: weigh them against the loop's instructions), each answered with:\n  agentctl loop reply ${quoted} <id> "<answer>"`);
      for (const c of fromAgents) console.log(`\n[${c.id}] ${loopStamp(c.at)} agent ${c.from}:\n${c.text}`);
    }
    for (const r of res.reviews ?? []) {
      console.log(`\nREVIEW ASKED (${r.id}). Do it in this run, after the loop's own work (or instead of it, if there's nothing to do):\n${r.prompt}`);
    }
    const limits = loop.paused ? null : subLimitsNotice(loop.runSettings);
    if (limits) console.log(`\n${limits}`);
    const levels = loop.paused ? null : taskLevelsNotice(loop.runSettings);
    if (levels) console.log(`\n${levels}`);
    const purpose = loopPurpose(loop);
    if (purpose) console.log(`\n${purposeNotice(purpose)}`);
    if (!loop.paused && !loop.summary && !loop.proposedSummary) console.log(`\n${taglineNotice(quoted)}`);
    for (const q of queueBlock) console.log(`\n${q}`);
    if (loop.instructions) {
      const by = loop.instructionsBy === 'owner' ? 'the person' : 'an agent';
      console.log(`\nInstructions (revision ${loop.instructionsRev}, last edited by ${by}${res.instructionsChanged ? '; CHANGED since your last run' : ''}). These are the loop's whole instructions: follow them, not an older copy. If the loop keeps them in a file too, keep the file the same text.\n----\n${loop.instructions}\n----`);
    } else {
      console.log(`\nNo instructions are saved for this loop. Save what the loop follows each run, as it is (its skill or prompt file, unchanged), so the person can read and edit it on the Loops tab:\n  agentctl loop set ${quoted} --instructions-file <file>`);
    }
    if (!loop.paused) {
      const used = loopStatusesUsed(loop);
      console.log(
        `\nStatus (required): name what the run is doing now, and again each time that changes, so the person sees where its time went:\n  agentctl loop status <name>\n` +
          `It must be one of: ${LOOP_STATUSES.join(', ')}${used.length ? ` (this loop mostly uses ${used.join(', ')})` : ''}. Details and numbers go in the run's "Run:" line, never the status. ` +
          `${loop.status?.auto ? `It's in "${loop.status.name}" until you name one; the first you name covers the run from its start. ` : loop.status ? `It's "${loop.status.name}" now. ` : ''}Time no status covers shows as "No status named".` +
          `\nA helper agent doing the run's work (one you start with the Agent tool) names the statuses itself as it goes: agentctl loop status works from inside it. Don't name Waiting for the time a helper works: that hides what it did.`,
      );
      console.log(
        `\nJobs: when the run hands work to a queue (a build, tests or a tour waiting for the lock), report it so its time shows on this run:\n` +
          `  agentctl loop job queue Build      (prints the job id; loop id for scripts: ${loop.id})\n` +
          `then, from the queue: agentctl loop job start <job id> when it runs, agentctl loop job done <job id> [--failed] when it's over.`,
      );
    }
    console.log(
      `\nWhen the run is done, end your final message with a line of its own (it ends the run: no loop end call needed):\n  Run: <one line: what this run did>      (or Idle: <why>, if there was nothing to do)\n` +
        `A loop never waits on the person: when it needs their decision or go, it asks on the Feedback tab and goes with its default. When the task can't go on without the answer, it asks with --task <key> (the task waits as Blocked until they answer) and takes the next task. There's always something to work on: waiting on an answer is no reason for an Idle run.`,
    );
    return;
  }

  if (verb === 'status') {
    const status = rest.join(' ').trim();
    if (!status && !('clear' in flags)) throw new UsageError('Usage: agentctl loop status "<what it\'s doing now: Build, Tests, Locked>" [--lock <name>] | agentctl loop status --clear');
    const s = findCallingSession();
    const context = readContext(s.sessionId);
    const loop = loopForStatus(context, listSubagents(s.sessionId).length);
    if (!loop) throw new UsageError('No run of a loop is open in this session: start one with agentctl loop run "<name>"');
    const lock = flags.lock?.trim();
    const res = await post<WriteResponse<Loop>>(loadConfig(), '/loops/status', { loop: loop.id, status: status || null, ...(lock ? { lock } : {}) });
    for (const w of res.warnings) console.log(`Note: ${w}`);
    const on = res.stored.status?.lock ? ` (on ${res.stored.status.lock})` : '';
    console.log(status ? `"${loop.name}" is now: ${status}${on}` : `Status cleared for "${loop.name}".`);
    return;
  }

  if (verb === 'end') {
    const s = findCallingSession();
    const context = readContext(s.sessionId);
    if (!context.loop) throw new UsageError('No run of a loop is open in this session: start one with agentctl loop run "<name>"');
    const note = rest.join(' ').trim();
    const status = flags.status?.trim();
    const res = await post<WriteResponse<Loop>>(loadConfig(), '/loops/end', {
      agentId: s.agentId,
      loop: context.loop.id,
      ...(note ? { note } : {}),
      ...('idle' in flags ? { idle: true } : {}),
      ...(status ? { status } : {}),
    });
    // The request's end then leaves the run as this said it ended.
    writeContext(s.sessionId, { ...readContext(s.sessionId), loopEnded: context.loop.id });
    for (const w of res.warnings) console.log(`Note: ${w}`);
    console.log(`Run of "${context.loop.name}" ended${'idle' in flags ? ' (nothing to do)' : ''}.`);
    if (!('idle' in flags)) syncTasksInBackground(s.cwd, s.sessionId);
    return;
  }

  if (verb === 'restart') {
    const [name] = rest;
    if (!name) throw new UsageError('Usage: agentctl loop restart "<name>"');
    const config = loadConfig();
    const s = findCallingSession();
    // The run it's in, whatever other projects' loops are called.
    const open = readContext(s.sessionId).loop;
    const loop = open?.name.toLowerCase() === name.trim().toLowerCase() ? open.id : await jobLoop(config, name, project);
    await post(config, '/loops/ask-restart', { agentId: s.agentId, loop });
    console.log(`A fresh session takes "${name}" over once this run is done. It knows only the loop's instructions and files: write down what it needs, then end the run.`);
    return;
  }

  if (verb === 'comment') {
    const [name, ...words] = rest;
    const text = words.join(' ').trim();
    if (!name || !text) throw new UsageError('Usage: agentctl loop comment "<loop name or id>" "<text>" [--game <name>]');
    const config = loadConfig();
    const s = findCallingSession();
    const loop = await jobLoop(config, name, project);
    const res = await post<WriteResponse<LoopComment>>(config, '/loops/agent-comment', { agentId: s.agentId, loop, text });
    console.log(
      `Comment ${res.stored.id} left on the loop, marked as from you (${res.stored.from}). It's handed over at the loop's next run; ` +
        `its answer comes back into this session as a message (if messages are on for this PC) and shows on the Loops tab. No need to wait for it.`,
    );
    return;
  }

  if (verb === 'job') {
    const [action, ...args] = rest;
    const jobUsage =
      'Usage: agentctl loop job queue "<Build|Tests|Tour>" [--lock <name>] [--task <key>] [--reason "<what it does>"] [--running] [--loop <loop id or name>] [--game <name>]  (prints the job id)\n' +
      '       agentctl loop job start <job id> [--reason "<what it does>"]\n' +
      '       agentctl loop job done <job id> [--failed]';
    const config = loadConfig();
    if (action === 'queue') {
      const name = args.join(' ').trim();
      if (!name) throw new UsageError(jobUsage);
      const loop = await jobLoop(config, flags.loop ?? process.env.AGENT_MANAGER_LOOP, project);
      const lock = (flags.lock ?? process.env.AGENT_MANAGER_LOCK ?? '').trim();
      const task = (flags.task ?? process.env.AGENT_MANAGER_TASK ?? '').trim();
      const reason = (flags.reason ?? process.env.AGENT_MANAGER_REASON ?? '').trim();
      const res = await post<WriteResponse<LoopJob>>(config, '/loops/job', {
        loop,
        name,
        state: 'running' in flags ? 'running' : 'queued',
        ...(lock ? { lock } : {}),
        ...(task ? { task } : {}),
        ...(reason ? { reason } : {}),
      });
      for (const w of res.warnings) console.error(`Note: ${w}`);
      // Only the id on stdout, so a script can keep it: id=$(agentctl loop job queue Build)
      console.log(res.stored.id);
      return;
    }
    if (action === 'start' || action === 'done') {
      const job = (args[0] ?? process.env.AGENT_MANAGER_JOB ?? '').trim();
      if (!job) throw new UsageError(jobUsage);
      const state = action === 'start' ? 'running' : 'failed' in flags ? 'failed' : 'done';
      const reason = action === 'start' ? (flags.reason ?? '').trim() : '';
      const res = await post<WriteResponse<LoopJob>>(config, '/loops/job', { job, state, ...(reason ? { reason } : {}) });
      console.log(`Job ${res.stored.name} (${job}): ${res.stored.state}.`);
      return;
    }
    throw new UsageError(jobUsage);
  }

  if (verb === 'new') {
    const name = rest.join(' ').trim();
    const instructions = instructionsArg(flags);
    const machine = flags.on?.trim();
    if (!name || !instructions || !machine)
      throw new UsageError('Usage: agentctl loop new "<name>" --on <PC> --asked [--game <name>] [--every 20m] [--goal "<line>"] [--lead] [--model <model>] [--effort <level>] (--instructions "<Markdown>" | --instructions-file <file>)');
    if (!('asked' in flags)) throw new UsageError('Only the person makes a new loop: run this when they asked you for it in their own words, with --asked. Otherwise they make it on the Loops tab (New loop)');
    const cadenceSeconds = cadenceArg(flags.every) ?? 1200;
    const s = findCallingSession();
    const runSettings = { ...(flags.model?.trim() ? { model: flags.model.trim() } : {}), ...(flags.effort?.trim() ? { effort: flags.effort.trim() } : {}) };
    const res = await post<LoopDraftResponse>(loadConfig(), '/loops/new-asked', {
      agentId: s.agentId,
      asked: true,
      name,
      project: project ?? s.project,
      goal: flags.goal?.trim() || null,
      instructions,
      cadenceSeconds,
      runSettings: Object.keys(runSettings).length ? runSettings : null,
      ...('lead' in flags ? { lead: true } : {}),
      machine,
    });
    const d = res.draft;
    console.log(
      `New loop "${d.name}" in ${d.project}, every ${formatCadence(d.cadenceSeconds)}: ${d.start?.machine ?? machine} opens its session at its next heartbeat. ` +
        `The Loops tab shows it as being set up until its first run${d.lead ? ", which makes it the project's lead" : ''}; then agentctl loop list --game "${d.project}" lists it.`,
    );
    return;
  }

  if (verb === 'set') {
    const name = rest.join(' ').trim();
    const cadenceSeconds = cadenceArg(flags.every);
    const instructions = instructionsArg(flags);
    const tagline = flags.tagline?.trim().replace(/\s+/g, ' ') || undefined;
    const asked = 'asked' in flags;
    const lead = 'lead' in flags ? true : 'no-lead' in flags ? false : undefined;
    if (!name || (cadenceSeconds === undefined && !instructions && !tagline && lead === undefined))
      throw new UsageError('Usage: agentctl loop set "<name>" [--every <cadence>] [--tagline "<line>"] [--lead | --no-lead] [--asked] [--instructions "<Markdown>" | --instructions-file <file>]');
    if (asked && cadenceSeconds === undefined && !tagline && lead === undefined) throw new UsageError('--asked goes with --every, --tagline or --lead: the cadence, tagline or lead the person asked you for');
    if (lead !== undefined && !asked) throw new UsageError("--lead and --no-lead go with --asked: the person picks the project's lead loop, on the Loops tab or by asking you");
    if (tagline && tagline.length > LOOP_SUMMARY_LENGTH) throw new UsageError(`The tagline is ${tagline.length} characters: shorten it to ${LOOP_SUMMARY_LENGTH} at most`);
    const s = findCallingSession();
    const res = await post<WriteResponse<Loop>>(loadConfig(), '/loops/set', {
      agentId: s.agentId,
      name,
      ...(project ? { project } : {}),
      ...(cadenceSeconds !== undefined ? { cadenceSeconds } : {}),
      ...(instructions ? { instructions } : {}),
      ...(tagline ? { summary: tagline } : {}),
      ...(lead !== undefined ? { lead } : {}),
      ...(asked ? { asked: true } : {}),
    });
    for (const w of res.warnings) console.log(`Note: ${w}`);
    const kept = res.stored.cadenceSeconds;
    const theirs = asked && kept === cadenceSeconds ? ", the person's cadence now (as if they set it on the Loops tab), so no --every changes it" : '';
    const cadence = cadenceSeconds === undefined ? '' : kept === cadenceSeconds ? `runs every ${formatCadence(cadenceSeconds)}${theirs}` : `cadence unchanged: every ${kept ? formatCadence(kept) : 'none'}`;
    const taglineSaid = !tagline
      ? ''
      : res.stored.summary === tagline
        ? "the person's tagline now"
        : res.stored.proposedSummary === tagline
          ? 'tagline proposed: it shows on the Loops tab until the person keeps it or writes their own'
          : 'tagline unchanged';
    const leadSaid = lead === undefined ? '' : res.stored.lead ? `${res.stored.project}'s lead loop now: it hands work to the other loops, and doesn't build` : 'not the lead';
    const said = [instructions ? `instructions saved (revision ${res.stored.instructionsRev})` : '', cadence, taglineSaid, leadSaid].filter(Boolean);
    console.log(`Loop "${res.stored.name}": ${said.join(', ')}.`);
    if (theirs) {
      const flag = cadenceFlag(cadenceSeconds!);
      const change = res.stored.cadenceChange;
      const first = change?.steps[0];
      if (res.stored.agentId === s.agentId) console.log(`If you haven't yet: reschedule its runs to every ${formatCadence(cadenceSeconds!)}, and change --every to ${flag} (or drop it) where they start.`);
      // A change just made from another session: say whether the loop's own session has it yet.
      else if (change && change.seconds === cadenceSeconds && change.steps.length === 1 && first?.step === 'asked')
        console.log(first.note?.includes('Sent to the session now') ? 'Its own session was sent it now, to reschedule.' : "Its own session is told at the loop's next run.");
    }
    return;
  }

  /** The id of the loop of that name: this session's own, or the one in this project. */
  const loopByName = async (config: Config, name: string) => {
    const s = findCallingSession();
    const context = readContext(s.sessionId);
    if (context.loop?.name.toLowerCase() === name.trim().toLowerCase()) return context.loop.id;
    const { loops } = await get<LoopsResponse>(config, '/loops');
    const game = (project ?? s.project).toLowerCase();
    const named = loops.filter((l) => l.name.toLowerCase() === name.trim().toLowerCase());
    const id = (named.find((l) => (l.project ?? '').toLowerCase() === game) ?? (named.length === 1 ? named[0] : undefined))?.id;
    if (!id) throw new NotFoundError(`No loop named "${name}"${named.length > 1 ? ' in this project (pass --game <name>)' : ''}. agentctl loop list shows them.`);
    return id;
  };

  if (verb === 'reply') {
    const [name, comment, ...words] = rest;
    const text = words.join(' ').trim();
    if (!name || !comment || !text) throw new UsageError('Usage: agentctl loop reply "<name>" <comment id> "<answer>"');
    const config = loadConfig();
    const id = await loopByName(config, name);
    await post(config, '/loops/reply', { loop: id, comment, text });
    console.log(`Answered comment ${comment} on "${name}".`);
    return;
  }

  if (verb === 'titles') {
    const config = loadConfig();
    if (!flags.file) {
      const res = await get<{ suggestions: UntitledSuggestion[] }>(config, '/loops/suggestion-titles');
      console.log(JSON.stringify(res.suggestions, null, 2));
      return;
    }
    const path = resolve(flags.file);
    if (!existsSync(path)) throw new UsageError(`No file at ${path}`);
    let titles: SuggestionTitle[];
    try {
      titles = JSON.parse(readFileSync(path, 'utf8')) as SuggestionTitle[];
    } catch (e) {
      throw new UsageError(`${path} isn't JSON: ${(e as Error).message}`);
    }
    const res = await post<{ set: number }>(config, '/loops/suggestion-titles', { titles });
    console.log(`${res.set} of ${titles.length} titles set. The person sees them in Approve all on the Loops tab.`);
    return;
  }

  if (verb === 'review') {
    const [name, review] = rest;
    const reviewUsage = 'Usage: agentctl loop review "<name>" <review id> --start | --file <answer.json>';
    if (!name || !review || (!('start' in flags) && !flags.file)) throw new UsageError(reviewUsage);
    const config = loadConfig();
    const id = await loopByName(config, name);
    if ('start' in flags) {
      await post(config, '/loops/review-answer', { loop: id, review });
      console.log(`Review ${review} of "${name}": marked as begun. Answer it with --file <answer.json> when it's done.`);
      return;
    }
    const path = resolve(flags.file!);
    if (!existsSync(path)) throw new UsageError(`No file at ${path}`);
    let answer: unknown;
    try {
      answer = JSON.parse(readFileSync(path, 'utf8'));
    } catch (e) {
      throw new UsageError(`${path} isn't JSON: ${(e as Error).message}`);
    }
    const res = await post<WriteResponse<LoopReview>>(config, '/loops/review-answer', { loop: id, review, answer });
    for (const w of res.warnings) console.log(`Note: ${w}`);
    const a = res.stored.answer!;
    console.log(`Review ${review} of "${name}" answered: ${a.working.length} working, ${a.notWorking.length} not working, ${a.issues.length} issues, ${a.suggestions.length} suggestions. The person sees it on the Loops tab.`);
    return;
  }

  throw new UsageError(usage);
}

// ---- releases ----

async function releaseCommand(args: ParsedArgs) {
  const { positional, flags, lists } = args;
  if (positional[0] === 'list') return releaseListCommand(flags);
  if (positional[0] === 'plan') return releasePlanCommand(flags);
  if (positional[0] === 'progress') return releaseProgressCommand(positional.slice(1).join(' ').trim(), flags);
  if (positional[0] === 'move') return releaseMoveCommand(positional.slice(1).join(' ').trim(), flags);
  // Started by --upload and the heartbeat: no session is calling.
  if (positional[0] === 'send-files') return sendReleaseFiles(loadConfig());
  const usage = 'Usage: agentctl release "<version>" (--url <link> | --upload <file>) [--title "<name>"] [--notes "<Markdown>"] [--comment "<text>"] [--date <YYYY-MM-DD>] (see agentctl help)';
  const version = positional.join(' ').trim();
  if (!version) throw new UsageError(usage);
  // Only what's given is sent: resending a version corrects just those, and "" clears one.
  const body: Record<string, unknown> = { version };
  if (flags.url !== undefined) body.url = flags.url.trim();
  if (flags.title !== undefined) body.title = flags.title.trim() || null;
  if (flags.comment !== undefined) body.comment = flags.comment.trim() || null;
  if (flags.notes !== undefined) body.notes = (flags.notes.trim() === '-' ? await readStdin() : flags.notes).trim() || null;
  if (flags['notes-file']) {
    if (flags.notes !== undefined) throw new UsageError('Give the change notes with --notes or --notes-file, not both');
    const path = resolve(flags['notes-file']);
    if (!existsSync(path)) throw new UsageError(`No file at ${path}`);
    body.notes = readFileSync(path, 'utf8').trim() || null;
  }
  if (lists.link?.every((l) => l.trim() === '')) body.links = null;
  else if (lists.link) {
    try {
      body.links = lists.link.map(releaseLinkArg);
    } catch (e) {
      throw new UsageError((e as Error).message);
    }
  }
  if (flags.game?.trim()) body.project = flags.game.trim();
  if (flags.product?.trim()) body.product = flags.product.trim();
  if (flags.type?.trim()) body.type = flags.type.trim().toLowerCase();
  if (flags.date?.trim()) body.releasedAt = flags.date.trim();
  const file = flags.upload?.trim() ? uploadFileArg(flags.upload.trim()) : null;
  if (file) body.upload = file.input;
  // Screenshots given replace the ones sent before; --screenshot "" just removes them.
  const shotPaths = (lists.screenshot ?? []).map((p) => p.trim()).filter(Boolean);
  if (lists.screenshot) body.clearScreenshots = true;
  if (shotPaths.length > LIMITS.releaseScreenshots) throw new UsageError(`A release holds at most ${LIMITS.releaseScreenshots} screenshots`);
  let shots: FeedbackFile[];
  try {
    shots = shotPaths.map(readFeedbackFile);
  } catch (e) {
    throw new UsageError((e as Error).message);
  }
  const notPicture = shots.find((f) => !f.contentType.startsWith('image/'));
  if (notPicture) throw new UsageError(`${notPicture.name}: a screenshot must be a PNG, JPEG, WebP or GIF picture`);

  const s = findCallingSession();
  const config = loadConfig();
  const res = await post<ReleaseCreateResponse>(config, '/releases', { agentId: s.agentId, ...body }, file ? 20_000 : undefined);
  if (file && res.stored.upload) keepUpload(res.stored.id, res.stored.upload.run, file);
  const attached: string[] = [];
  const missed: string[] = [];
  for (const f of shots) {
    const path = `/releases/screenshot?${new URLSearchParams({ id: res.stored.id, name: f.name })}`;
    let error: Error | null = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        await postFile(config, path, f.bytes, f.contentType);
        error = null;
        break;
      } catch (e) {
        error = e as Error;
      }
    }
    if (error) missed.push(`${f.name}: ${error.message}`);
    else attached.push(f.name);
  }
  if ('json' in flags) {
    console.log(JSON.stringify({ id: res.stored.id, url: res.releaseUrl, updated: res.updated, attached, notAttached: missed }));
    return;
  }
  const name = `${releaseNameOf({ ...res.stored, agentName: s.name })} ${res.stored.version}`;
  console.log(`${res.updated ? 'Updated' : 'Announced'} ${name}: ${res.releaseUrl}`);
  if (file) console.log(`${file.input.fileName} is uploading to Google Drive in the background${res.stored.upload?.isRelease ? ', and its link becomes the release\'s when it\'s up' : ''}. You\'re done: don\'t wait for it. Leave the file where it is until the Releases tab says it\'s uploaded.`);
  if (attached.length) console.log(`Screenshots: ${attached.join(', ')}`);
  for (const m of missed) console.log(`Screenshot not attached: ${m}`);
  for (const w of res.warnings) console.log(`Note: ${w}`);
}

/** `agentctl release progress`: where the release this session works on is, for the Releases tab. */
async function releaseProgressCommand(status: string, flags: Record<string, string>) {
  if (!status) throw new UsageError('Usage: agentctl release progress "<what you\'re doing now>" [--version <v>] [--game <name>] [--error "<text>"] [--retry <n/of>] [--blocked "<why>"]');
  const body: Record<string, unknown> = { agentId: findCallingSession().agentId, status };
  for (const k of ['game', 'version', 'error', 'retry', 'blocked'] as const) if (flags[k]?.trim()) body[k] = flags[k].trim();
  const { progress } = await post<ReleaseProgressResponse>(loadConfig(), '/releases/progress', body);
  if ('json' in flags) {
    console.log(JSON.stringify(progress));
    return;
  }
  const name = `${progress.game}${progress.version ? ` ${progress.version}` : ''}`;
  console.log(`${name}: ${progress.blocked ? `blocked (${progress.blocked})` : status}. Step ${progress.steps.length}, shown on the Releases tab.`);
}

/** `agentctl release plan`: the version to give the next release, and whether one is due. */
async function releasePlanCommand(flags: Record<string, string>) {
  const params = new URLSearchParams();
  if (flags.game?.trim()) params.set('game', flags.game.trim());
  else params.set('agentId', findCallingSession().agentId);
  if (flags.product?.trim()) params.set('product', flags.product.trim());
  const plan = await get<ReleasePlan>(loadConfig(), `/releases/plan?${params}`);
  const only = flags.for?.trim() || null;
  const wanted = instructionsFor(plan.instructions ?? [], only);
  if (plan.instructions) plan.instructions = wanted;
  if ('json' in flags) {
    console.log(JSON.stringify(plan, null, 2));
    return;
  }
  const s = plan.settings;
  const name = plan.product ? `${plan.game} · ${plan.product}` : plan.game;
  const cadence =
    s.cadence === 'progress'
      ? `after every ${s.progressStories} finished stories`
      : s.cadence === 'scheduled'
        ? `on ${s.days.map((d) => ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d]).join(', ')} at ${s.time} (${s.timeZone})`
        : 'when the person says so';
  const from = plan.source === 'game' ? 'its own' : plan.source === 'default' ? 'the default for every project' : 'the built-in';
  console.log(`Release plan for ${name} (${from} release settings, set on the Releases tab):`);
  console.log(`  Last release: ${plan.last ? `${plan.last.version} on ${plan.last.releasedAt.slice(0, 10)}` : 'none yet'}`);
  console.log(`  Stories finished since: ${plan.storiesSince}${plan.stories.length ? ` (${plan.stories.slice(0, 5).map((x) => x.story).join('; ')}${plan.storiesSince > 5 ? '; …' : ''})` : ''}`);
  console.log(`  Cadence: release ${cadence}. ${plan.due ? 'A release is DUE now.' : 'No release is due.'}`);
  console.log(`  ${plan.why}`);
  if (plan.next) console.log(`  Next version: ${plan.next} (${plan.bump}: ${plan.storiesSinceMinor} stories and ${plan.releasesSinceMinor} releases since MINOR last went up; it goes up at ${s.minorStories} of either)`);
  if (plan.hotfix) console.log(`  A critical fix can go out any time as ${plan.hotfix}.`);
  console.log('  Never raise the major version (the first number): only the person does.');
  if (!wanted.length) return;
  console.log(`\nThe person's instructions${only ? ` for ${only}` : ''}. Follow them before you make the build, and say in the release's --comment what you did for each:`);
  if (!only && wanted.some((f) => !sameRelease(f.name, EVERY_RELEASE)))
    console.log(`Each is for the release it names: follow "${EVERY_RELEASE}" and the one you're making, not the others.`);
  for (const f of wanted) console.log(`\n===== ${f.name} (revision ${f.rev}) =====\n${f.text}`);
}

async function releaseListCommand(flags: Record<string, string>) {
  const params = new URLSearchParams({ limit: flags.limit ?? '20' });
  if (flags.game) params.set('game', flags.game);
  if (flags.type) params.set('type', flags.type.trim().toLowerCase());
  const { releases, truncated } = await get<ReleasesResponse>(loadConfig(), `/releases?${params}`);
  if ('json' in flags) {
    console.log(JSON.stringify(releases, null, 2));
    return;
  }
  if (releases.length === 0) {
    console.log(`No releases yet${flags.game ? ` for ${flags.game}` : ''}.`);
    return;
  }
  for (const r of releases) {
    const title = r.title ? ` "${r.title}"` : '';
    const up = r.upload && r.upload.state !== 'done' ? `  (${r.upload.fileName}: ${r.upload.state}, ${releaseUploadPercent(r.upload)}%)` : '';
    console.log(`${releasedAtOf(r).slice(0, 10)}  ${releaseNameOf(r)} ${r.version}${title}  ${r.url}${up}`);
  }
  if (truncated) console.log('(more releases exist; raise --limit or narrow with --game)');
}

async function releaseMoveCommand(from: string, flags: Record<string, string>) {
  const project = flags.game?.trim();
  if (!from || !project) throw new UsageError('Usage: agentctl release move "<game name they have now>" --game <the game> [--product <name>] [--from-product <name>] [--dry-run]');
  const body: Record<string, unknown> = { from, project };
  if (flags.product !== undefined) body.product = flags.product.trim() || null;
  if (flags['from-product'] !== undefined) body.fromProduct = flags['from-product'].trim() || null;
  if ('dry-run' in flags) body.test = true;
  const res = await post<ReleaseMoveResponse>(loadConfig(), '/releases/move', body);
  if ('json' in flags) {
    console.log(JSON.stringify(res));
    return;
  }
  const to = `${project}${typeof body.product === 'string' ? ` · ${body.product}` : ''}`;
  console.log(`${res.test ? 'Would move' : 'Moved'} ${res.moved.length} release${res.moved.length === 1 ? '' : 's'} from ${from} to ${to}${res.moved.length ? `: ${res.moved.join(', ')}` : ''}`);
  if (res.skipped.length) console.log(`Left alone (${to} already has that version): ${res.skipped.join(', ')}`);
}

// ---- tasks ----

const TASK_SUBCOMMANDS = ['list', 'add', 'show', 'start', 'done', 'block', 'hold', 'drop', 'move', 'edit', 'relate', 'unrelate', 'depend', 'undepend', 'import', 'sync', 'reply', 'comment', 'answer', 'estimate'];
const TASK_VERBS: Record<string, TaskStatus> = { start: 'doing', done: 'done', block: 'blocked', hold: 'hold', drop: 'dropped' };

/** The calling session, or null when agentctl isn't run from one. */
function callingSessionOrNull() {
  try {
    return findCallingSession();
  } catch (e) {
    if (e instanceof NotFoundError) return null;
    throw e;
  }
}

/** The project tasks go to (--game, or the calling session's) and the session, to name who changed them. */
function taskTarget(flags: Record<string, string>): { project: string; agentId?: string } {
  const s = callingSessionOrNull();
  const project = flags.game?.trim() || s?.project;
  if (!project) throw new UsageError("Give the project with --game <name>: this isn't run from a Claude Code session, so it can't be worked out");
  return { project, ...(s ? { agentId: s.agentId } : {}) };
}

async function taskBody(flags: Record<string, string>): Promise<string | null | undefined> {
  if (flags['body-file']) {
    if (flags.body !== undefined) throw new UsageError('Give the description with --body or --body-file, not both');
    const path = resolve(flags['body-file']);
    if (!existsSync(path)) throw new UsageError(`No file at ${path}`);
    return readFileSync(path, 'utf8').trim() || null;
  }
  if (flags.body === undefined) return undefined;
  return (flags.body.trim() === '-' ? await readStdin() : flags.body).trim() || null;
}

function taskStatusArg(value: string | undefined): TaskStatus {
  const status = taskStatusOf(value);
  if (!status) throw new UsageError(`The status must be one of ${TASK_STATUSES.join(', ')}`);
  return status;
}

const ownSessionLine = (o: { machine: string }) => `the person started it in a session of its own on ${o.machine}: loops leave it`;

const taskLine = (t: Pick<TaskSummary, 'key' | 'status' | 'title' | 'group' | 'agentName' | 'note' | 'openComments' | 'priority' | 'points' | 'mediaCount' | 'related' | 'dependsOn' | 'ownSession'>, waitsOn: readonly string[] = []) =>
  `${t.key.padEnd(8)} ${TASK_STATUS_LABEL[t.status].padEnd(11)} ${t.points ? `[${t.points} pt${t.points === 1 ? '' : 's'}] ` : ''}${t.priority && t.priority !== 'normal' ? `(${TASK_PRIORITY_LABEL[t.priority]} priority) ` : ''}${t.title}${t.group ? `  [${t.group}]` : ''}${t.status === 'blocked' && t.note ? `  (blocked: ${t.note})` : ''}${t.status === 'hold' && t.note ? `  (on hold: ${t.note})` : ''}` +
  (t.ownSession ? `  (${ownSessionLine(t.ownSession)})` : '') +
  (t.openComments ? `  (${t.openComments === 1 ? 'a comment' : `${t.openComments} comments`} from the person to answer)` : '') +
  (t.mediaCount ? `  (${t.mediaCount === 1 ? 'a picture' : `${t.mediaCount} pictures`}: tasks show saves them)` : '') +
  (waitsOn.length ? `  (waits for ${waitsOn.join(', ')})` : '') +
  (t.related?.length ? `  (related: ${t.related.join(', ')})` : '');

/**
 * Saves a task's pictures into `dir` (default: task-pictures/<project>/<key> in the agentctl folder)
 * and gives their paths. One already there, the same size, isn't fetched again.
 */
async function saveTaskMedia(config: Config, task: TaskDetailResponse['task'], dir?: string): Promise<string[]> {
  const files = task.media ?? [];
  if (files.length === 0) return [];
  const safe = (s: string) => s.replace(/[\\/:*?"<>|\s]+/g, '_');
  const folder = resolve(dir ?? resolve(home(), 'task-pictures', safe(task.project), safe(task.key)));
  mkdirSync(folder, { recursive: true });
  const saved: string[] = [];
  for (const m of files) {
    // Never a path from the server: the name alone, after the file's id so two "image.png" don't clash.
    const path = resolve(folder, `${m.id.slice(0, 8)}-${safe(m.name ?? 'picture')}`);
    if (!existsSync(path) || statSync(path).size !== m.bytes) {
      writeFileSync(path, await getFile(config, `/tasks/media?${new URLSearchParams({ project: task.project, key: task.key, media: m.id })}`));
    }
    saved.push(path);
  }
  return saved;
}

async function tasksListCommand(flags: Record<string, string>) {
  const { project } = taskTarget(flags);
  const params = new URLSearchParams({ project });
  const status = flags.status ? taskStatusArg(flags.status) : null;
  if (status) params.set('status', status);
  const config = loadConfig();
  const { tasks } = await get<TasksResponse>(config, `/tasks?${params}`);
  if ('json' in flags) {
    console.log(JSON.stringify(tasks, null, 2));
    return;
  }
  if (!tasks.length) {
    console.log(`${project} has no tasks${status ? ` ${TASK_STATUS_LABEL[status]}` : ''} yet. Add one with agentctl tasks add "<title>" --effort <points>.`);
    return;
  }
  // One status alone leaves out the tasks these may wait for: the whole board says.
  const board = status && tasks.some((t) => t.dependsOn?.length) ? (await get<TasksResponse>(config, `/tasks?${new URLSearchParams({ project })}`)).tasks : tasks;
  const byKey = tasksByKey(board);
  const shown: TaskStatus[] = status ? [status] : 'all' in flags ? [...TASK_STATUSES] : ['doing', 'blocked', 'new', 'hold'];
  for (const st of shown) {
    const list = tasks.filter((t) => t.status === st).sort((a, b) => compareTaskKeys(a.key, b.key));
    if (!list.length) continue;
    console.log(`${TASK_STATUS_LABEL[st]} (${list.length}):`);
    for (const t of list) console.log(`  ${taskLine(t, openDependencies(t, byKey).map((d) => d.key))}`);
  }
  const hidden = tasks.filter((t) => !shown.includes(t.status));
  if (hidden.length) console.log(`And ${hidden.length} done or dropped (agentctl tasks list --all).`);
  const asked = tasks.filter((t) => t.openComments);
  if (asked.length) console.log(`The person commented on ${asked.map((t) => t.key).join(', ')}: read one with agentctl tasks show <key>, and answer with agentctl tasks reply <key> "<answer>".`);
}

async function tasksShowCommand(key: string, flags: Record<string, string>) {
  const { project } = taskTarget(flags);
  const config = loadConfig();
  const { task } = await get<TaskDetailResponse>(config, `/tasks/item?${new URLSearchParams({ project, key })}`);
  const saved = await saveTaskMedia(config, task, flags.save);
  if ('json' in flags) {
    console.log(JSON.stringify({ ...task, ...(saved.length ? { saved } : {}) }, null, 2));
    return;
  }
  console.log(`${task.key}: ${task.title}`);
  console.log(`${TASK_STATUS_LABEL[task.status]}${task.group ? ` · ${task.group}` : ''}${task.type ? ` · ${task.type}` : ''} · ${task.project}${task.source ? ` · from ${task.source}` : ''}`);
  if (isOpenStatus(task.status)) console.log(levelLine(task));
  if (task.note) console.log(`Note: ${task.note}`);
  if (task.loop) console.log(`Loop: ${task.loop}`);
  if (task.ownSession) console.log(`Own session: ${ownSessionLine(task.ownSession)}`);
  if (task.commit) console.log(`Commit: ${task.commit}${task.commitUrl ? ` (${task.commitUrl})` : ''}: git show ${task.commit.slice(0, 12)} has the work`);
  const { tasks: board } = await get<TasksResponse>(config, `/tasks?${new URLSearchParams({ project })}`);
  const byKey = tasksByKey(board);
  if (task.dependsOn?.length) {
    const open = openDependencies(task, byKey).length;
    console.log(`Depends on (${open ? `${open} not finished yet: don't build this before` : 'all finished'}):`);
    for (const k of task.dependsOn) {
      const d = byKey.get(k.toUpperCase());
      console.log(`  ${d ? taskLine(d) : `${k}  (not on the board)`}`);
    }
  }
  const needing = dependentsOf(task.key, board).filter((t) => isOpenStatus(t.status));
  if (needing.length) console.log(`Tasks that wait for it: ${needing.map((t) => t.key).join(', ')}`);
  if (task.related?.length) {
    console.log(`Related (the same code or system: take the open ones together and ship them in one build):`);
    for (const k of task.related) {
      const r = byKey.get(k.toUpperCase());
      console.log(`  ${r ? taskLine(r) : `${k}  (not on the board)`}`);
    }
  }
  if (task.body) console.log(`\n${task.body}\n`);
  if (saved.length) console.log(`${saved.length === 1 ? 'A picture' : `${saved.length} pictures`} from the person, saved here (look at ${saved.length === 1 ? 'it' : 'them'}):\n${saved.map((p) => `  ${p}`).join('\n')}\n`);
  for (const step of task.history) console.log(`  ${step.at.slice(0, 16).replace('T', ' ')}  ${TASK_STATUS_LABEL[step.status]} (${step.by === 'owner' ? 'the person' : step.by})${step.note ? `: ${step.note}` : ''}`);
  const comments = task.comments ?? [];
  if (comments.length) {
    console.log('\nComments:');
    for (const c of comments) {
      const open = !c.byAgent && !c.answeredAt;
      console.log(`  ${c.at.slice(0, 16).replace('T', ' ')}  ${c.byAgent ? c.from : `${c.from} (the person)`}${open ? ' — not answered yet' : ''}:`);
      if (c.text) console.log(c.text.replace(/^/gm, '    '));
      const pictures = saved.filter((p) => c.media?.some((id) => basename(p).startsWith(`${id.slice(0, 8)}-`)));
      if (pictures.length) console.log(`    Pictures: ${pictures.map((p) => basename(p)).join(', ')}`);
    }
    if (comments.some((c) => !c.byAgent && !c.answeredAt)) console.log(`\nAnswer with: agentctl tasks reply ${task.key} "<your answer>"`);
  }
}

/** reply (or comment): the agent's comment on a task, which answers the person's open ones. */
async function tasksReplyCommand(rest: string[], flags: Record<string, string>) {
  const [key, ...words] = rest;
  const text = words.join(' ').trim() === '-' ? (await readStdin()).trim() : words.join(' ').trim();
  if (!key?.trim() || !text) throw new UsageError('Usage: agentctl tasks reply <key> "<your answer>" (- reads it from stdin)');
  const res = await post<TaskCommentResponse>(loadConfig(), '/tasks/comment', { ...taskTarget(flags), key: key.trim(), text }, 15_000);
  if ('json' in flags) {
    console.log(JSON.stringify(res.comment));
    return;
  }
  console.log(`${res.task.key}: ${res.delivery}.`);
}

/** answer: the agent answers the person's comment on the project's tasks (not on one task), by the comment's id. */
async function tasksAnswerCommand(rest: string[], flags: Record<string, string>) {
  const [id, ...words] = rest;
  const text = words.join(' ').trim() === '-' ? (await readStdin()).trim() : words.join(' ').trim();
  if (!id?.trim() || !text) throw new UsageError('Usage: agentctl tasks answer <comment id> "<your answer>" (the id is in its message; - reads the answer from stdin)');
  const target = taskTarget(flags);
  const res = await post<WriteResponse<TaskProjectComment>>(loadConfig(), '/tasks/project-reply', { ...target, comment: id.trim(), text }, 15_000);
  if ('json' in flags) {
    console.log(JSON.stringify(res.stored));
    return;
  }
  console.log(`Answered the comment on the tasks of ${target.project}.`);
}

/** add, move, start, done, block, drop and edit: one POST /tasks. */
async function tasksSaveCommand(sub: string, rest: string[], flags: Record<string, string>) {
  const target = taskTarget(flags);
  const body: Record<string, unknown> = { ...target };
  if (sub === 'add') {
    const title = rest.join(' ').trim();
    if (!title) throw new UsageError('Usage: agentctl tasks add "<title>" --effort <points> [--key <O-009>] [--body "<Markdown>"] [--type <kind of work>] [--group "<name>"]');
    if (flags.effort === undefined && flags.points === undefined) throw new UsageError(`--effort is required: how much work the task is, in points:\n${pointsScale()}`);
    body.title = title;
    body.create = true;
    if (flags.key?.trim()) body.key = flags.key.trim();
    if (flags.status) body.status = taskStatusArg(flags.status);
  } else {
    const key = rest[0]?.trim();
    if (!key) throw new UsageError(`Usage: agentctl tasks ${sub} <key>${sub === 'move' ? ' <status>' : ''} (the key from agentctl tasks list, such as T-12)`);
    body.key = key;
    if (sub === 'move') body.status = taskStatusArg(rest[1] ?? flags.status);
    else if (TASK_VERBS[sub]) body.status = TASK_VERBS[sub];
    if (body.status === 'hold' && !flags.note?.trim()) throw new UsageError(HOLD_NEEDS_REASON);
    else if (flags.status) body.status = taskStatusArg(flags.status);
    if (flags.title?.trim()) body.title = flags.title.trim();
  }
  const description = await taskBody(flags);
  if (description !== undefined) body.body = description;
  if (flags.type !== undefined) body.type = flags.type.trim() ? workTypeFlag(flags.type.trim()) : null;
  if (flags.group !== undefined) body.group = flags.group.trim() || null;
  if (flags.priority !== undefined) {
    const priority = flags.priority.trim() ? taskPriorityOf(flags.priority) : 'normal';
    if (!priority) throw new UsageError(`--priority must be one of ${TASK_PRIORITIES.join(', ')}`);
    body.priority = priority;
  }
  const effort = flags.effort ?? flags.points;
  if (effort !== undefined) {
    const points = effort.trim() ? taskPointsOf(effort) : null;
    if (effort.trim() && !points) throw new UsageError(`--effort must be points on the scale:\n${pointsScale()}`);
    body.points = points;
  }
  if (flags.note !== undefined) body.note = flags.note.trim() || null;
  if (flags.related?.trim()) body.relate = flags.related.split(/[\s,]+/).filter(Boolean);
  if (flags['depends-on']?.trim()) body.depend = flags['depends-on'].split(/[\s,]+/).filter(Boolean);
  const s = callingSessionOrNull();
  // Moved in a loop's run, or by its session or a sub-agent of it after the run: the loop is on it,
  // so the Tasks tab counts it for the loop.
  const context = s ? readContext(s.sessionId) : null;
  const loop = context ? (context.loop ?? loopAfterRun(context)) : undefined;
  if (loop && body.status) body.loop = loop.name;
  Object.assign(body, taskCommit(sub, typeof body.key === 'string' ? body.key : null, flags, s?.cwd ?? process.cwd()));
  const res = await post<TaskWriteResponse>(loadConfig(), '/tasks', body, 15_000);
  if ('json' in flags) {
    console.log(JSON.stringify({ ...res.stored, url: res.taskUrl }));
    return;
  }
  const t: Task = res.stored;
  console.log(res.created ? `Added ${t.key} to ${t.project} (${TASK_STATUS_LABEL[t.status]}): ${res.taskUrl}` : `${t.key} is ${TASK_STATUS_LABEL[t.status]}: ${t.title} (${res.taskUrl})`);
  if (res.created && sub === 'add') console.log(`Starting on it? agentctl story "${t.key}: ${t.title}" puts it In progress.`);
  if (res.similar?.length) {
    console.log(`\nOpen tasks that look like it. Relate the ones that touch the same code or system, so a loop ships them in one build:`);
    for (const s of res.similar) console.log(`  ${s.key.padEnd(8)} ${TASK_STATUS_LABEL[s.status].padEnd(11)} ${s.title}`);
    console.log(`  agentctl tasks relate ${t.key} ${res.similar.map((s) => s.key).join(' ')}   (keep only the ones that are)`);
  }
  for (const w of res.warnings) console.log(`Note: ${w}`);
}

/** depend and undepend: the first task can't start before the others are done, or no longer waits for them. */
async function tasksDependCommand(sub: 'depend' | 'undepend', rest: string[], flags: Record<string, string>) {
  const keys = rest.flatMap((k) => k.split(/[\s,]+/)).filter(Boolean);
  if (keys.length < 2) throw new UsageError(`Usage: agentctl tasks ${sub} <key> <key> [<key>...] (the first task ${sub === 'depend' ? 'waits for' : 'no longer waits for'} the others)`);
  const res = await post<TaskWriteResponse>(loadConfig(), '/tasks', { ...taskTarget(flags), key: keys[0], [sub]: keys.slice(1) }, 15_000);
  if ('json' in flags) {
    console.log(JSON.stringify({ ...res.stored, url: res.taskUrl }));
    return;
  }
  const on = res.stored.dependsOn ?? [];
  console.log(`${res.stored.key} depends on ${on.length ? on.join(', ') : 'no other task'} (${res.taskUrl})`);
  for (const w of res.warnings) console.log(`Note: ${w}`);
}

/** relate and unrelate: links a task to others (both ways), or takes links off. */
async function tasksRelateCommand(sub: 'relate' | 'unrelate', rest: string[], flags: Record<string, string>) {
  const keys = rest.flatMap((r) => r.split(/[\s,]+/)).filter(Boolean);
  if (keys.length < 2) throw new UsageError(`Usage: agentctl tasks ${sub} <key> <key> [<key>...] (the first task is ${sub === 'relate' ? 'linked to' : 'unlinked from'} the others)`);
  const [key, ...others] = keys;
  const res = await post<TaskWriteResponse>(loadConfig(), '/tasks', { ...taskTarget(flags), key, [sub]: others }, 15_000);
  if ('json' in flags) {
    console.log(JSON.stringify({ ...res.stored, url: res.taskUrl }));
    return;
  }
  const related = res.stored.related ?? [];
  console.log(`${res.stored.key} is related to ${related.length ? related.join(', ') : 'no other task'} (${res.taskUrl})`);
  for (const w of res.warnings) console.log(`Note: ${w}`);
}

/** The points scale, a line each, for usage errors. */
const pointsScale = () => TASK_POINTS.map((p) => `  ${String(p).padStart(2)}  ${TASK_POINTS_ABOUT[p]}`).join('\n');

async function tasksEstimateCommand(flags: Record<string, string>) {
  const { project } = taskTarget(flags);
  const limit = flags.limit ? Number(flags.limit) : undefined;
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) throw new UsageError('--limit must be a number of tasks');
  const order = 'order' in flags;
  const dry = 'dry-run' in flags;
  const res = await runEstimate(loadConfig(), project, { limit, dry, report: order, log: order ? undefined : (line) => console.log(line) });
  if (order) return;
  if (res.failed) throw new Error(`Guessed ${res.set} task${res.set === 1 ? '' : 's'}' points, then: ${res.failed}`);
  console.log(
    dry
      ? `Would give these points (a first batch; nothing sent).`
      : res.set
        ? `Guessed effort points for ${res.set} of ${res.project}'s tasks; ${res.remaining ? `${res.remaining} still have none (run it again)` : 'every task has points now'}.`
        : `Every task of ${res.project} has points already.`,
  );
}

/**
 * The commit a task change links: --commit, or for done, HEAD when its subject names the task
 * ("T-12: ...", "Task 12: ..."). One task is one commit where it can be, so the Tasks tab links the
 * work, and a later session reads it there (git show) instead of carrying notes.
 */
function taskCommit(sub: string, key: string | null, flags: Record<string, string>, cwd: string): { commit?: string; commitUrl?: string } {
  const root = findRepoRoot(cwd);
  const given = flags.commit?.trim();
  if (given) {
    const sha = root ? resolveCommit(root, given) : null;
    if (!sha) throw new UsageError(`No commit ${given} in ${root ?? cwd}: give the id git printed when it committed`);
    const url = commitInfo(root!, sha)?.url;
    return { commit: sha, ...(url ? { commitUrl: url } : {}) };
  }
  if (sub !== 'done' || !key || !root) return {};
  const head = readHead(root);
  const info = head ? commitInfo(root, head) : null;
  if (!info || !taskKeysIn(info.subject).includes(normalizeTaskKey(key))) return {};
  return { commit: info.sha, ...(info.url ? { commitUrl: info.url } : {}) };
}

/** The tasks in a folder, each finished one with a link to the commit that finished it. */
function scanForImport(folder: string, base: string, skip: readonly string[]): ScanResult {
  let scan: ScanResult;
  try {
    scan = scanTaskFolder(folder, base, skip, { dates: true });
  } catch (e) {
    throw new UsageError((e as Error).message);
  }
  const remote = originUrl(base);
  if (remote) {
    for (const t of scan.tasks) {
      const url = t.commit ? commitWebUrl(remote, t.commit) : null;
      if (url) t.commitUrl = url;
    }
  }
  return scan;
}

/** Sends tasks to POST /tasks/import, in parts so no one request carries too many descriptions. */
async function sendTasks(config: Config, project: string, agentId: string | undefined, tasks: ScannedTask[], dry: boolean): Promise<TaskImportResponse> {
  const total: TaskImportResponse = { ok: true, test: dry, project, created: [], updated: [], unchanged: [], warnings: [], rekeyed: [] };
  for (let i = 0; i < tasks.length; i += 100) {
    const part = tasks.slice(i, i + Math.min(100, TASK_LIMITS.importTasks));
    const res = await post<TaskImportResponse>(config, '/tasks/import', { project, ...(agentId ? { agentId } : {}), tasks: part, ...(dry ? { test: true } : {}) }, 60_000);
    total.project = res.project;
    total.created.push(...res.created);
    total.updated.push(...res.updated);
    total.unchanged.push(...res.unchanged);
    total.warnings.push(...res.warnings);
    total.rekeyed!.push(...(res.rekeyed ?? []));
  }
  return total;
}

const rekeyedLine = (moves: string[]) =>
  `${moves.length} task${moves.length === 1 ? '' : 's'} moved to the key ${moves.length === 1 ? 'its file gives' : 'their files give'} (${moves.slice(0, 4).join(', ')}${moves.length > 4 ? ', …' : ''}).`;

async function tasksImportCommand(folderArg: string | undefined, flags: Record<string, string>, lists: Record<string, string[]>) {
  if (!folderArg) throw new UsageError('Usage: agentctl tasks import <folder> [--game <name>] [--skip <name>]... [--dry-run]');
  const folder = resolve(folderArg);
  const base = findRepoRoot(folder) ?? folder;
  const project = flags.game?.trim() || projectName(folder);
  const skip = lists.skip ?? [];
  const scan = scanForImport(folder, base, skip);
  const dry = 'dry-run' in flags;
  if (!scan.tasks.length) {
    console.log(`No task files found in ${folder}. Tasks are Markdown files in status folders (todo, in-progress, done...) or named like a story (story-12-..., bug-3-...).`);
    return;
  }
  const config = loadConfig();
  const total = await sendTasks(config, project, callingSessionOrNull()?.agentId, scan.tasks, dry);
  if (!dry) rememberTaskFolder({ folder, base, project: total.project, skip }, scan.tasks, new Date().toISOString());
  if ('json' in flags) {
    console.log(JSON.stringify({ ...total, tasks: scan.tasks.map(({ body: _b, ...t }) => t), notes: scan.notes }, null, 2));
    return;
  }
  if (dry) {
    for (const t of scan.tasks) console.log(`  ${(t.key ?? '(new)').padEnd(8)} ${TASK_STATUS_LABEL[t.status].padEnd(11)} ${t.title}${t.group ? `  [${t.group}]` : ''}  ← ${t.source}`);
  }
  const counts = (Object.keys(TASK_STATUS_LABEL) as TaskStatus[])
    .map((st) => [st, scan.tasks.filter((t) => t.status === st).length] as const)
    .filter(([, n]) => n)
    .map(([st, n]) => `${n} ${TASK_STATUS_LABEL[st]}`)
    .join(', ');
  console.log(
    `${dry ? 'Would import' : 'Imported'} ${scan.tasks.length} tasks into ${total.project} (${counts}): ${total.created.length} ${dry ? 'to add' : 'added'}, ${total.updated.length} ${dry ? 'to change' : 'changed'}, ${total.unchanged.length} already up to date.`,
  );
  if (total.rekeyed?.length) console.log(`${dry ? 'Would move: ' : ''}${rekeyedLine(total.rekeyed)}`);
  for (const n of [...scan.notes, ...total.warnings]) console.log(`Note: ${n}`);
  if (!dry) {
    console.log(`See them on the Tasks tab: ${config.url.replace(/\/$/, '')}/tasks?${new URLSearchParams({ project: total.project })}`);
    console.log("From now on each request that ends with a commit or ends a loop's run sends what changed in this folder by itself (agentctl tasks sync does it now).");
  }
}

/**
 * sync: sends the tasks that changed since they were last sent, for each folder this PC imported in
 * this repo (--repo, or every one with --all). The Stop hook (a commit, a run's end), done and loop
 * end start it in the background.
 */
async function tasksSyncCommand(flags: Record<string, string>) {
  const quiet = 'quiet' in flags;
  const say = (line: string) => (quiet ? logLine(`tasks sync: ${line}`) : console.log(line));
  const repo = 'all' in flags ? undefined : resolve(flags.repo?.trim() || findRepoRoot(process.cwd()) || process.cwd());
  const folders = taskFolders(repo);
  const config = loadConfig();
  // Every commit that names a task, first: a repo needs no task folder for its tasks' commits.
  const repos = repo ? (findRepoRoot(repo) ? [repo] : []) : [...new Map(folders.map((f) => [resolve(f.base).toLowerCase(), resolve(f.base)])).values()];
  for (const r of repos) {
    const project = folders.find((f) => resolve(f.base).toLowerCase() === r.toLowerCase())?.project ?? projectName(r);
    await syncTaskCommits(config, r, project, flags, say);
  }
  if (!folders.length) {
    if (!quiet) console.log(`No task folder was imported from ${repo ?? 'this PC'} yet: agentctl tasks import <folder> once, and from then on each finished request keeps it in step.`);
    return;
  }
  const agentId = callingSessionOrNull()?.agentId;
  for (const f of folders) {
    if (!existsSync(f.folder)) continue;
    if (!lockTaskFolder(f.folder)) {
      if (!quiet) console.log(`${f.folder}: another sync of it is running.`);
      continue;
    }
    try {
      const scan = scanForImport(f.folder, f.base, f.skip);
      const changed = changedTasks(f, scan.tasks);
      if (!changed.length) {
        if (!quiet) console.log(`${f.project}: no task changed since the last sync.`);
        continue;
      }
      const total = await sendTasks(config, f.project, agentId, changed, false);
      rememberTaskFolder({ folder: f.folder, base: f.base, project: total.project, skip: f.skip }, changed, new Date().toISOString());
      say(`${total.project}: ${changed.length} changed task${changed.length === 1 ? '' : 's'} sent (${total.created.length} added, ${total.updated.length} changed).`);
      if (total.rekeyed?.length) say(rekeyedLine(total.rekeyed));
      for (const w of total.warnings) say(`Note: ${w}`);
    } catch (e) {
      if (!quiet) throw e;
      logLine(`tasks sync of ${f.folder} failed: ${(e as Error).message}`);
    } finally {
      unlockTaskFolder(f.folder);
    }
  }
}

/**
 * Sends the repo's commits since the last sync that name tasks (POST /tasks/commits), so each task
 * keeps all of them. With --days, those of the last n days again. Best effort when quiet.
 */
async function syncTaskCommits(config: Config, repo: string, project: string, flags: Record<string, string>, say: (line: string) => void) {
  const quiet = 'quiet' in flags;
  const lock = `${repo}#commits`;
  if (!lockTaskFolder(lock)) return;
  try {
    const days = flags.days ? Math.min(365, Math.max(1, Math.floor(Number(flags.days)) || TASK_COMMIT_LIMITS.firstDays)) : undefined;
    const read = readTaskCommits(repo, days ? null : (readCommitsState(repo)?.head ?? null), days);
    if (!read) return;
    const updated = new Set<string>();
    for (let i = 0; i < read.commits.length; i += TASK_COMMIT_LIMITS.sent) {
      const res = await post<TaskCommitsResponse>(config, '/tasks/commits', { project, commits: read.commits.slice(i, i + TASK_COMMIT_LIMITS.sent) }, 60_000);
      for (const k of res.updated) updated.add(k);
    }
    writeCommitsState(repo, read.head, new Date().toISOString());
    if (read.commits.length || !quiet) say(`${project}: ${read.commits.length} commit${read.commits.length === 1 ? '' : 's'} naming tasks sent; ${updated.size} task${updated.size === 1 ? '' : 's'} got new ones.`);
  } catch (e) {
    if (!quiet) throw e;
    logLine(`tasks sync of ${repo}'s commits failed: ${(e as Error).message}`);
  } finally {
    unlockTaskFolder(lock);
  }
}

/**
 * Starts agentctl tasks sync in the background for the session's repo (its commits naming tasks, and
 * any task folder this PC imported there): the session neither waits for it nor reads its output.
 */
function syncTasksInBackground(cwd: string, sessionId: string) {
  try {
    // Any repo: its commits that name tasks go to their tasks, with or without a task folder.
    const repo = findRepoRoot(cwd);
    if (!repo) return;
    const script = process.argv[1] ?? paths.script();
    spawn(process.execPath, [script, 'tasks', 'sync', '--repo', repo, '--quiet'], {
      cwd: repo,
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      env: { ...process.env, AGENT_MANAGER_SESSION: sessionId },
    }).unref();
  } catch (e) {
    logLine(`tasks sync not started: ${(e as Error).message}`);
  }
}

/** Starts agentctl artifacts scan in the background. Marked first, so sessions starting meanwhile don't each read it all. */
function scanArtifactsInBackground() {
  try {
    writeFileSync(paths.artifactScan(), JSON.stringify({ at: new Date().toISOString() }));
    spawn(process.execPath, [process.argv[1] ?? paths.script(), 'artifacts', 'scan', '--quiet'], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
  } catch (e) {
    logLine(`artifacts scan not started: ${(e as Error).message}`);
  }
}

/** Starts agentctl connectors scan in the background: it sends only what changed. */
function scanConnectorsInBackground(cwd: string, sessionId: string) {
  try {
    const repo = findRepoRoot(cwd) ?? cwd;
    const script = process.argv[1] ?? paths.script();
    spawn(process.execPath, [script, 'connectors', 'scan', '--repo', repo, '--quiet'], {
      cwd: repo,
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      env: { ...process.env, AGENT_MANAGER_SESSION: sessionId },
    }).unref();
  } catch (e) {
    logLine(`connectors scan not started: ${(e as Error).message}`);
  }
}

/** Starts agentctl tests sync in the background: the waiting logs go up, then the repo's tests are catalogued. */
function syncTestsInBackground(cwd: string, sessionId: string) {
  try {
    const repo = findRepoRoot(cwd) ?? cwd;
    const script = process.argv[1] ?? paths.script();
    spawn(process.execPath, [script, 'tests', 'sync', '--repo', repo, '--quiet'], {
      cwd: repo,
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      env: { ...process.env, AGENT_MANAGER_SESSION: sessionId },
    }).unref();
  } catch (e) {
    logLine(`tests sync not started: ${(e as Error).message}`);
  }
}

async function tasksCommand(args: ParsedArgs) {
  const { positional, flags, lists } = args;
  const [sub = 'list', ...rest] = positional;
  switch (sub) {
    case 'list':
      return tasksListCommand(flags);
    case 'show':
      if (!rest[0]) throw new UsageError('Usage: agentctl tasks show <key>');
      return tasksShowCommand(rest[0], flags);
    case 'import':
      return tasksImportCommand(rest.join(' ').trim() || undefined, flags, lists);
    case 'sync':
      return tasksSyncCommand(flags);
    case 'reply':
    case 'comment':
      return tasksReplyCommand(rest, flags);
    case 'answer':
      return tasksAnswerCommand(rest, flags);
    case 'estimate':
      return tasksEstimateCommand(flags);
    case 'review-run': {
      // Started by the heartbeat for a review the person asked for: no session is calling.
      const [project, review] = rest;
      if (!project || !review || !flags.cwd) throw new UsageError('Usage: agentctl tasks review-run <project> <review id> --cwd <folder>');
      return runTaskReview(loadConfig(), project, review, flags.cwd);
    }
    case 'add':
    case 'start':
    case 'done':
    case 'block':
    case 'drop':
    case 'move':
    case 'edit':
      return tasksSaveCommand(sub, rest, flags);
    case 'depend':
    case 'undepend':
      return tasksDependCommand(sub, rest, flags);
    case 'relate':
    case 'unrelate':
      return tasksRelateCommand(sub, rest, flags);
    default:
      throw new UsageError(`Unknown "agentctl tasks ${sub}": use ${TASK_SUBCOMMANDS.join(', ')} (see agentctl help)`);
  }
}

// ---- install / uninstall ----

function readSettings(): Record<string, unknown> {
  const file = paths.claudeSettings();
  if (!existsSync(file)) return {};
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
  } catch (e) {
    throw new ConfigError(`${file} isn't valid JSON (${(e as Error).message}); fix it, then run install again`);
  }
}

function writeSettings(settings: Record<string, unknown>): string | null {
  const file = paths.claudeSettings();
  let backup: string | null = null;
  if (existsSync(file)) {
    backup = `${file}.bak-${new Date().toISOString().replace(/[:.]/g, '-')}`;
    copyFileSync(file, backup);
  }
  writeJsonFile(file, settings);
  return backup;
}

/**
 * AGENT_MANAGER_KEY as saved for the Windows user. A shell started before the key was saved
 * (such as one inside an already-open VS Code) doesn't have it in its environment yet.
 */
function userEnvKey(): string {
  if (process.platform !== 'win32') return '';
  try {
    const out = execFileSync('reg', ['query', 'HKCU\\Environment', '/v', 'AGENT_MANAGER_KEY'], { encoding: 'utf8', windowsHide: true });
    return /AGENT_MANAGER_KEY\s+REG_\w+\s+(\S+)/.exec(out)?.[1] ?? '';
  } catch {
    return '';
  }
}

async function installCommand(flags: Record<string, string>) {
  const saved = readJsonFile<Partial<Config>>(paths.config());
  // An update re-runs install with no flags: everything comes from the saved config.
  const url = (flags.url || process.env.AGENT_MANAGER_URL || saved?.url || '').replace(/\/+$/, '');
  const key = flags.key || process.env.AGENT_MANAGER_KEY || userEnvKey() || saved?.key || '';
  const machine = flags.machine || saved?.machine || defaultMachineName();
  if (!/^https?:\/\//.test(url)) throw new UsageError('Usage: agentctl install --url https://<your Agent Manager Delux> [--key <key>] [--machine <name>]');
  if (!key) throw new UsageError('No machine key: make one on the Keys tab, then set AGENT_MANAGER_KEY or pass --key');
  if ('allow-messages' in flags && 'no-messages' in flags) throw new UsageError('Pass --allow-messages or --no-messages, not both');
  const messages = 'allow-messages' in flags ? true : 'no-messages' in flags ? false : saved?.messages === true;
  if ('allow-approvals' in flags && 'no-approvals' in flags) throw new UsageError('Pass --allow-approvals or --no-approvals, not both');
  const approvals = 'allow-approvals' in flags ? true : 'no-approvals' in flags ? false : saved?.approvals === true;
  if ('auto-update' in flags && 'no-auto-update' in flags) throw new UsageError('Pass --auto-update or --no-auto-update, not both');
  const autoUpdate = 'auto-update' in flags ? true : 'no-auto-update' in flags ? false : saved?.autoUpdate !== false;
  if ('usage-line' in flags && 'no-usage-line' in flags) throw new UsageError('Pass --usage-line or --no-usage-line, not both');
  const usageLine = 'usage-line' in flags ? true : 'no-usage-line' in flags ? false : saved?.usageLine !== false;
  const config: Config = {
    url,
    key,
    machine,
    ...(saved?.prompts === false ? { prompts: false } : {}),
    ...(messages ? { messages: true } : {}),
    ...(approvals ? { approvals: true } : {}),
    ...(autoUpdate ? {} : { autoUpdate: false }),
    ...(usageLine ? {} : { usageLine: false }),
  };

  // Check the URL and key before touching anything.
  const check = await post<ReportResponse>(config, '/report', {
    agentId: `${machine}/agentctl`,
    kind: 'other',
    machine,
    test: true,
  });
  if (!check.ok) throw new SendError('Agent Manager Delux did not accept the test report');

  mkdirSync(dirname(paths.script()), { recursive: true });
  if (resolve(scriptPath()) !== resolve(paths.script())) copyFileSync(scriptPath(), paths.script());
  writeJsonFile(paths.config(), config);
  writeMachineName(machine);
  if (!messages) removeAllInboxes();

  const settings = withAgentctlStatusLine(withAgentctlHooks(readSettings(), process.execPath, paths.script(), { approvals }), process.execPath, paths.script(), usageLine);
  const backup = writeSettings(settings);
  const statusLine = hasAgentctlStatusLine(settings)
    ? "agentctl's: the model and the subscription's 5-hour and weekly use (--no-usage-line takes it off)"
    : usageLine
      ? "your own, kept: the Subscriptions tab learns a subscription's limits only when a request stops at one"
      : 'not added (--usage-line adds it)';
  // A heartbeat still running the old agentctl stops; the next hook event starts the new one.
  const daemon = readJsonFile<{ pid: number }>(paths.daemon());
  if (daemon && isAlive(daemon.pid)) process.kill(daemon.pid);
  // A self-update restarts the heartbeat now, so open sessions don't wait for their next hook.
  if ('after-update' in flags) {
    // Wait for the old one to let go of its lock, so the new one doesn't think it's still beating.
    for (let i = 0; i < 50 && daemon && isAlive(daemon.pid); i++) await new Promise((r) => setTimeout(r, 100));
    ensureDaemon(paths.script(), { force: true });
    // Nobody read update.md for this update: leave the sessions here a note about it.
    const notice = noticeAfterUpdate(versionOf(`${paths.script()}.bak`), INSTRUCTIONS_VERSION, readNotice(), new Date());
    if (notice) writeNotice(notice);
  }
  console.log(`Agent Manager Delux reporting is set up for ${machine} (instructions version ${INSTRUCTIONS_VERSION}, ${INSTRUCTIONS_UPDATED}).
  Config:    ${paths.config()}
  agentctl:  ${paths.script()}
  Hooks:     ${paths.claudeSettings()}${backup ? `\n  Backup:    ${backup}` : ''}
  Messages:  ${messages ? 'on: you can send messages to these sessions from Agent Manager Delux' : 'off (--allow-messages turns them on)'}
  Approvals: ${approvals ? 'on: you can resolve these sessions’ permission prompts and questions from Agent Manager Delux' : 'off (--allow-approvals turns them on)'}
  Updates:  ${autoUpdate ? 'on: "Update all PCs" (or Auto-update) in Agent Manager Delux updates agentctl here (--no-auto-update turns it off)' : 'off: update with the update sentence (--auto-update turns them on)'}
  Status line: ${statusLine}
New Claude Code sessions on this PC now appear at ${url}/agents within a few seconds.
Sessions that are already open start reporting once Claude Code reloads its settings.`);
}

function uninstallCommand() {
  const settings = readSettings();
  const cleaned = withAgentctlStatusLine(withoutAgentctlHooks(settings), process.execPath, paths.script(), false);
  if (JSON.stringify(cleaned) === JSON.stringify(settings)) {
    console.log('No agentctl hooks found; nothing to remove.');
    return;
  }
  const backup = writeSettings(cleaned);
  const d = readJsonFile<{ pid: number }>(paths.daemon());
  if (d && isAlive(d.pid)) process.kill(d.pid);
  removeAllInboxes();
  console.log(`Removed the agentctl hooks from ${paths.claudeSettings()}${backup ? ` (backup: ${backup})` : ''}.`);
}

// ---- perf ----

// ---- test / doctor ----

async function testCommand() {
  const config = loadConfig();
  const res = await post<ReportResponse>(config, '/report', {
    agentId: `${config.machine}/agentctl`,
    kind: 'other',
    machine: config.machine,
    activity: 'agentctl test',
    test: true,
  });
  console.log(`Agent Manager Delux at ${config.url} accepted a test report from ${config.machine}.`);
  if (res.warnings.length) console.log(`Warnings: ${res.warnings.join('; ')}`);
}

async function doctorCommand() {
  const lines: string[] = [];
  let config: Config | null = null;
  try {
    config = loadConfig();
    lines.push(`Config:     ${config.url}, machine ${config.machine}, key ${config.key.slice(0, 13)}…`);
  } catch (e) {
    lines.push(`Config:     ${(e as Error).message}`);
  }
  const settings = (() => {
    try {
      return readSettings();
    } catch (e) {
      lines.push(`Hooks:      ${(e as Error).message}`);
      return null;
    }
  })();
  if (settings) lines.push(`Hooks:      ${hasAgentctlHooks(settings) ? 'installed' : 'missing (run agentctl install)'} in ${paths.claudeSettings()}`);
  const d = readJsonFile<{ pid: number; beatAt: string }>(paths.daemon());
  lines.push(`Heartbeat:  ${d && isAlive(d.pid) ? `running (pid ${d.pid}, last beat ${d.beatAt})` : 'not running (starts with the next session)'}`);
  const live = listSessions().filter((s) => !s.endedAt);
  lines.push(`Sessions:   ${live.length} open${live.map((s) => `\n            ${s.name} (pid ${s.pid ?? '?'}${s.pid && !isAlive(s.pid) ? ', gone' : ''})`).join('')}`);
  if (config?.messages) {
    const ready = live.filter((s) => readInbox(s.sessionId)).length;
    lines.push(`Messages:   on; ${ready} of ${live.length} open sessions can take one (the rest after their next hook event)`);
  } else {
    lines.push('Messages:   off (agentctl install --allow-messages turns them on)');
  }
  if (config?.approvals) {
    const hooked = settings ? hasPermitHook(settings) : false;
    const waiting = live.reduce((n, s) => n + listPermits(s.sessionId).filter((p) => isAlive(p.pid)).length, 0);
    lines.push(`Approvals:  on; ${hooked ? `${waiting} prompt${waiting === 1 ? '' : 's'} waiting for a decision now` : 'but its hook is missing (run agentctl install --allow-approvals)'}`);
  } else {
    lines.push('Approvals:  off (agentctl install --allow-approvals turns them on)');
  }
  const attempt = lastAttempt();
  lines.push(
    `Updates:    ${config?.autoUpdate === false ? 'off (agentctl install --auto-update turns them on)' : 'on: "Update all PCs" or Auto-update updates this PC'}` +
      `; running ${fileSha256(paths.script())?.slice(0, 12) ?? '?'}` +
      (attempt ? `
            last: ${attempt.status} ${attempt.at}${attempt.error ? ` (${attempt.error})` : ''}` : ''),
  );
  if (config) {
    try {
      await post(config, '/report', { agentId: `${config.machine}/agentctl`, kind: 'other', machine: config.machine, test: true });
      lines.push('Connection: OK');
    } catch (e) {
      lines.push(`Connection: ${(e as Error).message}`);
    }
  }
  const log = existsSync(paths.log()) ? readFileSync(paths.log(), 'utf8').trim().split('\n').slice(-10) : [];
  lines.push(`Recent log: ${log.length ? `\n            ${log.join('\n            ')}` : 'empty'}`);
  console.log(lines.join('\n'));
}

/**
 * Only the part of the update log an agent hasn't read: the entries after the version it knew
 * (--since, or the version this PC had before its last update), so it needn't read the whole page.
 */
function changesCommand(flags: Record<string, string>) {
  const given = flags.since?.trim();
  if (given !== undefined && !/^\d+$/.test(given)) throw new UsageError('Usage: agentctl changes [--since <instructions version you knew>]');
  const since = given !== undefined ? Number(given) : (readNotice()?.from ?? INSTRUCTIONS_VERSION - 1);
  const entries = parseUpdateLog(BUILT_UPDATE_LOG).filter((e) => e.version > since);
  if (entries.length === 0) return console.log(`Nothing new since instructions version ${since}: this is version ${INSTRUCTIONS_VERSION}.`);
  let url = '$MANAGER_URL';
  try {
    url = loadConfig().url;
  } catch {
    // Not set up: leave the placeholder.
  }
  console.log(`What changed since instructions version ${since} (newest first):\n`);
  console.log(entries.map((e) => `## Version ${e.version} · ${e.date}\n${e.text.replaceAll('$MANAGER_URL', url)}`).join('\n\n'));
}

/**
 * After a self-update, tells the calling session once what happened and where to read what's new.
 * Never fails the command it follows; JSON output stays JSON.
 */
function showUpdateNotice(flags: Record<string, string>) {
  if ('json' in flags) return;
  try {
    const notice = readNotice();
    if (!notice) return;
    const s = findCallingSession();
    const context = readContext(s.sessionId);
    if (!noticeDue(notice, context.noticeSeen, new Date())) return;
    console.log(noticeText(notice, loadConfig().url));
    writeContext(s.sessionId, { ...readContext(s.sessionId), noticeSeen: notice.at });
  } catch {
    // No session to tell.
  }
}

// ---- main ----

async function main(argv: string[]): Promise<number> {
  const [command, ...rest] = argv;
  try {
    const args = parseArgs(rest);
    const { positional, flags, lists } = args;
    // Instructions and habits go on naming a project as it was.
    if (flags.game) flags.game = projectNow(flags.game.trim());
    switch (command) {
      case 'hook':
        try {
          await hookCommand();
        } catch (e) {
          logLine(`hook: ${(e as Error).message}`);
        }
        return 0; // a hook never reports failure to Claude Code; the log has it
      case 'daemon':
        await runDaemon();
        return 0;
      case 'steam':
        return await steamCommand(loadConfig(), positional, flags);
      case 'youtube':
        // Started by the heartbeat for a batch the owner started on the site: no session is calling.
        if (positional[0] !== 'run') throw new UsageError('Usage: agentctl youtube run (the heartbeat starts it; the person starts batches on the Assets tab)');
        await runYouTube(loadConfig());
        return 0;
      case 'sub-calls':
        try {
          const note = subCallsOutput(await readStdin(), Number(positional[0]), paths.subCalls());
          if (note) await new Promise<void>((done) => process.stdout.write(`${note}\n`, () => done()));
        } catch (e) {
          logLine(`sub-calls: ${(e as Error).message}`);
        }
        return 0;
      case 'statusline':
        await statusLineCommand();
        return 0;
      case 'install':
        await installCommand(flags);
        return 0;
      case 'uninstall':
        uninstallCommand();
        return 0;
      case 'status':
        await statusCommand(positional, flags);
        return 0;
      case 'tasks':
        await tasksCommand(args);
        return 0;
      case 'chat-run': {
        // Started by the inbox check for a question from the Chat tab: no session is calling.
        const [project, thread, question] = positional;
        if (!project || !thread || !question || !flags.cwd) throw new UsageError('Usage: agentctl chat-run <project> <thread id> <question id> --cwd <folder>');
        await runChat(loadConfig(), project, thread, question, flags.cwd);
        return 0;
      }
      case 'locks': {
        // Started by the heartbeat for a review of a project's locks the person asked for: no session is calling.
        const [verb, project, review] = positional;
        if (verb !== 'review-run' || !project || !review || !flags.cwd) throw new UsageError('Usage: agentctl locks review-run <project> <review id> --cwd <folder>');
        await runLockReview(loadConfig(), project, review, flags.cwd);
        return 0;
      }
      case 'task':
        // "agentctl task add ..." meant the board: "agentctl task" alone sets the current step.
        if (positional.length > 1 && TASK_SUBCOMMANDS.includes(positional[0]!)) {
          await tasksCommand(args);
          return 0;
        }
        await pinCommand(command, positional, flags);
        showUpdateNotice(flags);
        return 0;
      case 'story':
        await pinCommand(command, positional, flags);
        showUpdateNotice(flags);
        return 0;
      case 'done':
        await doneCommand(positional, flags, lists);
        showUpdateNotice(flags);
        return 0;
      case 'feedback':
        await feedbackCommand(args);
        return 0;
      case 'blocker':
        await blockerCommand(args);
        return 0;
      case 'release':
        await releaseCommand(args);
        return 0;
      case 'loop':
        await loopCommand(args);
        showUpdateNotice(flags);
        return 0;
      case 'event':
        await eventCommand(args, loadConfig, () => findCallingSession().agentId!);
        return 0;
      case 'retro':
        await retroCommand(args, loadConfig, () => findCallingSession().agentId!, (c, name) => loopNamed(c, name, flags.game?.trim() || undefined));
        return 0;
      case 'assets':
      case 'asset':
        await assetsCommand(args, loadConfig);
        return 0;
      case 'tests':
        // Started by the heartbeat for a review of a project's tests: no session is calling.
        if (positional[0] === 'review-run') {
          const [, project, review] = positional;
          if (!project || !review || !flags.cwd) throw new UsageError('Usage: agentctl tests review-run <project> <review id> --cwd <folder>');
          await runTestReview(loadConfig(), project, review, flags.cwd);
          return 0;
        }
        await testsCommand(args, loadConfig, () => {
          const s = findCallingSession();
          return { agentId: s.agentId, agentName: s.name, project: s.project, story: readContext(s.sessionId).story ?? null };
        });
        return 0;
      case 'tokens': {
        // Started by the heartbeat for a review of where a project's tokens go: no session is calling.
        const [sub, project, review] = positional;
        if (sub !== 'review-run' || !project || !review || !flags.cwd) throw new UsageError('Usage: agentctl tokens review-run <project> <review id> --cwd <folder>');
        await runTokenReview(loadConfig(), project, review, flags.cwd);
        return 0;
      }
      case 'artifacts':
      case 'artifact':
        await artifactsCommand(args, loadConfig, findCallingSession);
        return 0;
      case 'connectors':
        await connectorsCommand(
          args,
          loadConfig,
          () => findCallingSession().project ?? null,
          () => findCallingSession().name,
        );
        return 0;
      case 'perf':
        await perfCommand(positional, flags);
        return 0;
      case 'crashes':
        await crashesCommand(positional, flags);
        return 0;
      case 'test':
        await testCommand();
        return 0;
      case 'doctor':
        await doctorCommand();
        return 0;
      case 'signin-report':
        // The sign-in window the heartbeat opened says how it went (signin.ts).
        await signInReportCommand(positional, flags);
        return 0;
      case 'approvals-report':
        // The window that asked to turn approvals on says how it went (approvals.ts).
        await approvalsReportCommand(positional);
        return 0;
      case 'version':
        console.log(`agentctl, instructions version ${INSTRUCTIONS_VERSION} (${INSTRUCTIONS_UPDATED})`);
        return 0;
      case 'changes':
        changesCommand(args.flags);
        return 0;
      case undefined:
      case 'help':
      case '--help':
      case '-h':
        console.log(HELP);
        return 0;
      default:
        throw new UsageError(`Unknown command "${command}". Run agentctl help.`);
    }
  } catch (e) {
    console.error(`agentctl: ${(e as Error).message}`);
    if (e instanceof UsageError) return 1;
    if (e instanceof ConfigError) return 2;
    if (e instanceof NotFoundError) return 3;
    if (e instanceof SendError) return 4;
    if (e instanceof UncommittedError) return 5;
    if (e instanceof StillOpenError) return 6;
    if (e instanceof NotAttachedError) return 7;
    if (e instanceof FeedbackFileError) return 1;
    if (e instanceof PerfUsageError) return 1;
    return 1;
  }
}

main(process.argv.slice(2)).then((code) => endWith(code));
