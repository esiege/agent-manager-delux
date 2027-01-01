// Registers every HTTP function with the Azure Functions host (Node v4 programming model).
// Routes sit under the default "api" prefix: /api/v1/...

import { app, type HttpRequest, type HttpResponseInit, type InvocationContext } from '@azure/functions';
import { guarded, type Ctx, type Handler } from './http';
import { getStore } from './store';
import { getAssetMediaStore, getMediaStore, getReleaseMediaStore } from './store/media';
import { heartbeat, report } from './handlers/ingest';
import { agent, agents, blocked, me } from './handlers/read';
import { createKey, listKeys, revokeKey } from './handlers/keys';
import { deleteAlert, listAlerts, saveAlert, sweepAlerts, testAlert } from './handlers/alerts';
import { agentctlStatus, approvalsAck, askApprovals, requestAgentctlUpdate } from './handlers/agentctl';
import { claudeReleases, requestClaudeCodeUpdate } from './handlers/claudeReleases';
import { crashDetail, listCrashes, machineNames, postCrash, setMachineName, unrealCrash } from './handlers/crashes';
import { ackMessage, inbox, sendMessage } from './handlers/messages';
import { liveOf, reportLive } from './handlers/live';
import { actOnChatChange, addChatMedia, answerChat, answerCloud, askChat, chatFeedback, chatJob, chatMedia, chatPartial, chatPartialText, chatText, deleteChat, editChat, listChats, nameChat, seenChat, setChatKey, setChatSettings, sendQueuedChat, stopChat, unqueueChat, unreadChats } from './handlers/chat';
import { hideAgents } from './handlers/hide';
import { resolvePermission } from './handlers/permissions';
import { reporting, reportingTokens } from './handlers/reporting';
import { taskEffort } from './handlers/taskEffort';
import { askTaskStart, taskStartAck, taskStarts } from './handlers/taskStart';
import { askLoopRestart } from './handlers/loopContext';
import { actOnReviewSuggestion, approveAllSuggestions, titleSuggestions, untitledSuggestions, agentCommentOnLoop, answerLoopReview, askLoopReview, askWhy, cancelLoopReview, loopReviewJob, loopReviews, reviewLaunchAck, commentOnLoop, deleteLoop, endLoopRun, listLoops, loopJob, loopRunDetail, replyLoopComment, resumeLoop, resumeLoopAck, runLoopNow, setAllLoops, setLoopQueue, setLoopStatus, setLoop, setProjectCadence, startLoopRun, updateLoop } from './handlers/loops';
import { labelLocks, listLocks } from './handlers/locks';
import { addRetroItem, decideRetro, decideRetroTheme, listRetros, putRetro, putRetroThemes, reviewRetro } from './handlers/retros';
import { createCalendarEvent, endCalendarEvent, listCalendar, replyCalendarEvent } from './handlers/calendar';
import { actOnLockReviewSuggestion, answerLockReview, askLockReview, cancelLockReview, lockReviewJob, lockReviewLaunchAck, lockReviews } from './handlers/lockReviews';
import { acceptedSuggestions, actOnTokenReviewSuggestion, answerTokenReview, askTokenReview, cancelTokenReview, tokenReviewJob, tokenReviewLaunchAck, tokenReviews } from './handlers/tokenReviews';
import { actOnTestReviewSuggestion, answerTestReview, askTestReview, cancelTestReview, testReviewJob, testReviewLaunchAck, testReviews } from './handlers/testReviews';
import { forgetProjectName, listProjectNames, renameProject, stepProjectRename, withProjectNames } from './handlers/projectNames';
import { listKnownProjects, listProjectSettings, saveProjectSettings } from './handlers/projects';
import { askPing, askSignIn, listSubscriptions, pingResult, saveSubscriptions, signInAck } from './handlers/subscriptions';
import { addTaskMedia, commentOnTask, rateTask, deleteTask, moveTask, addTaskCommits, importTasks, listTasks, saveTask, taskItem, taskMedia } from './handlers/tasks';
import { searchTasks } from './handlers/taskSearch';
import { actOnTaskReviewSuggestion, answerTaskReview, askTaskReview, cancelTaskReview, commentOnProject, replyOnProject, taskProject, taskReviewJob, taskReviewLaunchAck } from './handlers/taskProjects';
import { addJevRuns, jevReport, saveJevSettings } from './handlers/jev';
import { askTaskEstimate, saveTaskPoints, taskEstimateDone, unestimatedTasks } from './handlers/taskPoints';
import { askLoopDraft, discardLoopDraft, listLoopDrafts, loopStartAck, saveLoopDraft } from './handlers/loopDrafts';
import { perfSamples, perfSession, perfSessionDetail, perfSessions } from './handlers/perf';
import { addReleaseNotes, addReleaseScreenshot, cancelReleaseRequest, createRelease, setReleaseLoop, deleteRelease, deleteReleaseNote, listReleaseNotes, listReleases, listReleaseSettings, moveReleases, listIncomingReleases, postReleaseProgress, releasePlan, releaseScreenshot, requestRelease, saveReleaseSettings } from './handlers/releases';
import { listEpic, markEpicLive, saveEpicSettings } from './handlers/epic';
import { releaseUploadPc, setReleaseUpload } from './handlers/releaseUpload';
import { listReleaseInstructions, saveReleaseInstruction } from './handlers/releaseInstructions';
import { listSteam, promoteSteam, saveSteamSettings, stopSteamWait } from './handlers/steam';
import { listSteamUploads, startSteamChecks, startSteamUpload, steamBranchMade, steamPackaged, steamPc, stopSteamUpload } from './handlers/steamUpload';
import { linkFeedbackTasks } from './handlers/feedbackTasks';
import { addArtifactComments, addArtifacts, editArtifact, listArtifacts } from './handlers/artifacts';
import { ackConnectorInstall, addConnectorInstall, addConnectorInventory, cancelConnectorInstall, connectorSource, listConnectors, setConnectorNote } from './handlers/connectors';
import { deleteBottleneckReport, listBottleneckReports, runBottleneckReport } from './handlers/bottlenecks';
import { addTestCatalog, addTestLog, addTestRuns, describeTests, listTestCases, listTestRuns, setTestDescriptions, testCase, testLog } from './handlers/testRuns';
import { addAssetPart, assetFile, assetFolder, assetProject, assetVersion, assetFromFeedback, createAsset, deleteAsset, finishAsset, listAssets, moveAsset, updateAsset } from './handlers/assets';
import { connectYouTube, defaultYouTube, disconnectYouTube, getYouTube, googleCallback, sendYouTubePart, startYouTubeUpload, stopYouTubeUpload } from './handlers/youtube';
import {
  askYouTubeScan,
  controlYouTubeBatch,
  startYouTubeBatch,
  youtubeBatches,
  youtubePcBegin,
  youtubePcNext,
  youtubePcReport,
  youtubePcScan,
  youtubePlaylists,
  youtubeTest,
} from './handlers/youtubeBatch';
import { connectDrive, getAssetStorage, saveAssetStorage, syncDriveNow } from './handlers/assetStorage';
import {
  addAnswerMedia,
  addFeedbackMedia,
  createFeedback,
  feedbackReady,
  linkAddAnswerMedia,
  linkFeedback,
  linkMedia,
  linkRemoveAnswerMedia,
  linkRespond,
  removeAnswerMedia,
  feedbackInbox,
  feedbackItem,
  feedbackList,
  feedbackMedia,
  feedbackStatus,
  legacyBlocker,
  respondFeedback,
  closeManyFeedback,
} from './handlers/feedback';

function register(name: string, method: 'GET' | 'POST', route: string, handler: Handler) {
  app.http(name, {
    methods: [method],
    route,
    authLevel: 'anonymous', // callers are checked in code: the owner's sign-in or a machine key
    handler: async (request: HttpRequest, invocation: InvocationContext): Promise<HttpResponseInit> => {
      const env = process.env;
      let ctx: Ctx;
      try {
        ctx = { store: getStore(env), now: () => new Date(), env, media: getMediaStore(env), releaseMedia: getReleaseMediaStore(env), assetMedia: getAssetMediaStore(env) };
      } catch (e) {
        invocation.error((e as Error).message);
        return { status: 500, jsonBody: { error: (e as Error).message } };
      }
      const raw = method === 'GET' ? undefined : Buffer.from(await request.arrayBuffer());
      const body = raw ? raw.toString('utf8') : '';
      const res = await guarded(withProjectNames(handler), (m) => invocation.error(m))(
        { method: request.method, url: request.url, headers: request.headers as unknown as Headers, body, raw },
        ctx,
      );
      // Refusals go to Application Insights with their reason (never secrets: errors don't contain them).
      if (res.status >= 400 && res.status < 500) {
        invocation.warn(`${name} answered ${res.status}: ${(res.body as { error?: string }).error ?? ''}`);
      }
      const headers = { 'cache-control': 'no-store', ...res.headers };
      if (res.bytes) return { status: res.status, body: res.bytes, headers };
      return { status: res.status, jsonBody: res.body, headers };
    },
  });
}

register('report', 'POST', 'v1/report', report);
register('heartbeat', 'POST', 'v1/heartbeat', heartbeat);

register('me', 'GET', 'v1/me', me);
register('agents', 'GET', 'v1/agents', agents);
register('blockedAgents', 'GET', 'v1/agents/blocked', blocked);
register('agent', 'GET', 'v1/agent', agent);
register('hideAgents', 'POST', 'v1/agents/hide', hideAgents);
register('resolvePermission', 'POST', 'v1/agents/permission', resolvePermission);
register('reporting', 'GET', 'v1/reporting', reporting);
register('reportingTokens', 'GET', 'v1/reporting/tokens', reportingTokens);

register('perfSession', 'POST', 'v1/perf/session', perfSession);
register('perfSamples', 'POST', 'v1/perf/samples', perfSamples);
register('perfSessions', 'GET', 'v1/perf/sessions', perfSessions);
register('perfSessionDetail', 'GET', 'v1/perf/session', perfSessionDetail);
register('postCrash', 'POST', 'v1/perf/crash', postCrash);
register('crashDetail', 'GET', 'v1/perf/crash', crashDetail);
register('unrealCrash', 'POST', 'v1/perf/crash/unreal/{key}', unrealCrash);
register('listCrashes', 'GET', 'v1/perf/crashes', listCrashes);
register('machineNames', 'GET', 'v1/machine-names', machineNames);
register('setMachineName', 'POST', 'v1/machine-names', setMachineName);

register('createRelease', 'POST', 'v1/releases', createRelease);
register('listReleases', 'GET', 'v1/releases', listReleases);
register('deleteRelease', 'POST', 'v1/releases/delete', deleteRelease);
register('setReleaseUpload', 'POST', 'v1/releases/upload', setReleaseUpload);
register('releaseUploadPc', 'POST', 'v1/releases/upload/pc', releaseUploadPc);
register('moveReleases', 'POST', 'v1/releases/move', moveReleases);
register('releaseInstructions', 'GET', 'v1/releases/instructions', listReleaseInstructions);
register('saveReleaseInstruction', 'POST', 'v1/releases/instructions', saveReleaseInstruction);
register('releaseSettings', 'GET', 'v1/releases/settings', listReleaseSettings);
register('saveReleaseSettings', 'POST', 'v1/releases/settings', saveReleaseSettings);
register('listSteam', 'GET', 'v1/releases/steam', listSteam);
register('saveSteamSettings', 'POST', 'v1/releases/steam/settings', saveSteamSettings);
register('promoteSteam', 'POST', 'v1/releases/steam/promote', promoteSteam);
register('stopSteamWait', 'POST', 'v1/releases/steam/stop', stopSteamWait);
register('startSteamUpload', 'POST', 'v1/releases/steam/upload', startSteamUpload);
register('stopSteamUpload', 'POST', 'v1/releases/steam/upload/stop', stopSteamUpload);
register('steamBranchMade', 'POST', 'v1/releases/steam/upload/branch-made', steamBranchMade);
register('listSteamUploads', 'GET', 'v1/steam/uploads', listSteamUploads);
register('startSteamChecks', 'POST', 'v1/steam/checks', startSteamChecks);
register('steamPc', 'POST', 'v1/steam/pc', steamPc);
register('steamPackaged', 'POST', 'v1/steam/packaged', steamPackaged);
register('listEpic', 'GET', 'v1/releases/epic', listEpic);
register('saveEpicSettings', 'POST', 'v1/releases/epic/settings', saveEpicSettings);
register('markEpicLive', 'POST', 'v1/releases/epic/live', markEpicLive);
register('releasePlan', 'GET', 'v1/releases/plan', releasePlan);
register('requestRelease', 'POST', 'v1/releases/request', requestRelease);
register('incomingReleases', 'GET', 'v1/releases/incoming', listIncomingReleases);
register('releaseProgress', 'POST', 'v1/releases/progress', postReleaseProgress);
register('cancelReleaseRequest', 'POST', 'v1/releases/cancel', cancelReleaseRequest);
register('addReleaseNotes', 'POST', 'v1/releases/notes', addReleaseNotes);
register('listReleaseNotes', 'GET', 'v1/releases/notes', listReleaseNotes);
register('deleteReleaseNote', 'POST', 'v1/releases/notes/delete', deleteReleaseNote);
register('setReleaseLoop', 'POST', 'v1/releases/loop', setReleaseLoop);
register('addReleaseScreenshot', 'POST', 'v1/releases/screenshot', addReleaseScreenshot);
register('releaseScreenshot', 'GET', 'v1/releases/screenshot', releaseScreenshot);

register('listLoops', 'GET', 'v1/loops', listLoops);
register('startLoopRun', 'POST', 'v1/loops/run', startLoopRun);
register('loopRunDetail', 'GET', 'v1/loops/run', loopRunDetail);
register('endLoopRun', 'POST', 'v1/loops/end', endLoopRun);
register('setLoop', 'POST', 'v1/loops/set', setLoop);
register('replyLoopComment', 'POST', 'v1/loops/reply', replyLoopComment);
register('setLoopStatus', 'POST', 'v1/loops/status', setLoopStatus);
register('loopJob', 'POST', 'v1/loops/job', loopJob);
register('setLoopQueue', 'POST', 'v1/loops/queue', setLoopQueue);
register('listRetros', 'GET', 'v1/retros', listRetros);
register('putRetro', 'POST', 'v1/retros', putRetro);
register('reviewRetro', 'POST', 'v1/retros/review', reviewRetro);
register('decideRetro', 'POST', 'v1/retros/decide', decideRetro);
register('addRetroItem', 'POST', 'v1/retros/item', addRetroItem);
register('putRetroThemes', 'POST', 'v1/retros/themes', putRetroThemes);
register('decideRetroTheme', 'POST', 'v1/retros/themes/decide', decideRetroTheme);
register('listCalendar', 'GET', 'v1/calendar', listCalendar);
register('createCalendarEvent', 'POST', 'v1/calendar', createCalendarEvent);
register('endCalendarEvent', 'POST', 'v1/calendar/end', endCalendarEvent);
register('replyCalendarEvent', 'POST', 'v1/calendar/reply', replyCalendarEvent);
register('listLocks', 'GET', 'v1/locks', listLocks);
register('labelLocks', 'POST', 'v1/locks/label', labelLocks);
register('lockReviews', 'GET', 'v1/locks/reviews', lockReviews);
register('askLockReview', 'POST', 'v1/locks/review', askLockReview);
register('lockReviewLaunchAck', 'POST', 'v1/locks/review-launch', lockReviewLaunchAck);
register('lockReviewJob', 'GET', 'v1/locks/review-job', lockReviewJob);
register('answerLockReview', 'POST', 'v1/locks/review-answer', answerLockReview);
register('cancelLockReview', 'POST', 'v1/locks/review-cancel', cancelLockReview);
register('actOnLockReviewSuggestion', 'POST', 'v1/locks/review-suggestion', actOnLockReviewSuggestion);
register('tokenReviews', 'GET', 'v1/tokens/reviews', tokenReviews);
register('acceptedSuggestions', 'GET', 'v1/tokens/accepted', acceptedSuggestions);
register('askTokenReview', 'POST', 'v1/tokens/review', askTokenReview);
register('tokenReviewLaunchAck', 'POST', 'v1/tokens/review-launch', tokenReviewLaunchAck);
register('tokenReviewJob', 'GET', 'v1/tokens/review-job', tokenReviewJob);
register('answerTokenReview', 'POST', 'v1/tokens/review-answer', answerTokenReview);
register('cancelTokenReview', 'POST', 'v1/tokens/review-cancel', cancelTokenReview);
register('actOnTokenReviewSuggestion', 'POST', 'v1/tokens/review-suggestion', actOnTokenReviewSuggestion);
register('testReviews', 'GET', 'v1/tests/reviews', testReviews);
register('askTestReview', 'POST', 'v1/tests/review', askTestReview);
register('testReviewLaunchAck', 'POST', 'v1/tests/review-launch', testReviewLaunchAck);
register('testReviewJob', 'GET', 'v1/tests/review-job', testReviewJob);
register('answerTestReview', 'POST', 'v1/tests/review-answer', answerTestReview);
register('cancelTestReview', 'POST', 'v1/tests/review-cancel', cancelTestReview);
register('actOnTestReviewSuggestion', 'POST', 'v1/tests/review-suggestion', actOnTestReviewSuggestion);
register('agentCommentOnLoop', 'POST', 'v1/loops/agent-comment', agentCommentOnLoop);
register('updateLoop', 'POST', 'v1/loops/update', updateLoop);
register('setProjectCadence', 'POST', 'v1/loops/cadence', setProjectCadence);
register('setAllLoops', 'POST', 'v1/loops/set-all', setAllLoops);
register('commentOnLoop', 'POST', 'v1/loops/comment', commentOnLoop);
register('deleteLoop', 'POST', 'v1/loops/delete', deleteLoop);
register('resumeLoop', 'POST', 'v1/loops/resume', resumeLoop);
register('runLoopNow', 'POST', 'v1/loops/run-now', runLoopNow);
register('askLoopRestart', 'POST', 'v1/loops/ask-restart', askLoopRestart);
register('resumeLoopAck', 'POST', 'v1/loops/resume-ack', resumeLoopAck);
register('askLoopReview', 'POST', 'v1/loops/review', askLoopReview);
register('askWhy', 'POST', 'v1/loops/ask-why', askWhy);
register('answerLoopReview', 'POST', 'v1/loops/review-answer', answerLoopReview);
register('reviewLaunchAck', 'POST', 'v1/loops/review-launch', reviewLaunchAck);
register('loopReviewJob', 'GET', 'v1/loops/review-job', loopReviewJob);
register('loopReviews', 'GET', 'v1/loops/reviews', loopReviews);
register('untitledSuggestions', 'GET', 'v1/loops/suggestion-titles', untitledSuggestions);
register('titleSuggestions', 'POST', 'v1/loops/suggestion-titles', titleSuggestions);
register('listLoopDrafts', 'GET', 'v1/loops/new', listLoopDrafts);
register('saveLoopDraft', 'POST', 'v1/loops/new', saveLoopDraft);
register('askLoopDraft', 'POST', 'v1/loops/new-asked', askLoopDraft);
register('loopStartAck', 'POST', 'v1/loops/new-ack', loopStartAck);
register('discardLoopDraft', 'POST', 'v1/loops/new-discard', discardLoopDraft);
register('listKnownProjects', 'GET', 'v1/projects', listKnownProjects);
register('listProjectNames', 'GET', 'v1/projects/names', listProjectNames);
register('renameProject', 'POST', 'v1/projects/names', renameProject);
register('stepProjectRename', 'POST', 'v1/projects/names/step', stepProjectRename);
register('forgetProjectName', 'POST', 'v1/projects/names/forget', forgetProjectName);
register('listProjectSettings', 'GET', 'v1/projects/settings', listProjectSettings);
register('listSubscriptions', 'GET', 'v1/subscriptions', listSubscriptions);
register('saveSubscriptions', 'POST', 'v1/subscriptions', saveSubscriptions);
register('askSignIn', 'POST', 'v1/subscriptions/sign-in', askSignIn);
register('signInAck', 'POST', 'v1/subscriptions/sign-in-ack', signInAck);
register('askPing', 'POST', 'v1/subscriptions/ping', askPing);
register('pingResult', 'POST', 'v1/subscriptions/ping-result', pingResult);
register('saveProjectSettings', 'POST', 'v1/projects/settings', saveProjectSettings);
register('cancelLoopReview', 'POST', 'v1/loops/review-cancel', cancelLoopReview);
register('actOnReviewSuggestion', 'POST', 'v1/loops/review-suggestion', actOnReviewSuggestion);
register('approveAllSuggestions', 'POST', 'v1/loops/approve-suggestions', approveAllSuggestions);

register('saveTask', 'POST', 'v1/tasks', saveTask);
register('listTasks', 'GET', 'v1/tasks', listTasks);
register('importTasks', 'POST', 'v1/tasks/import', importTasks);
register('taskItem', 'GET', 'v1/tasks/item', taskItem);
register('addTaskCommits', 'POST', 'v1/tasks/commits', addTaskCommits);
register('addTaskMedia', 'POST', 'v1/tasks/media', addTaskMedia);
register('taskMedia', 'GET', 'v1/tasks/media', taskMedia);
register('searchTasks', 'GET', 'v1/tasks/search', searchTasks);
register('taskEffort', 'GET', 'v1/tasks/effort', taskEffort);
register('rateTask', 'POST', 'v1/tasks/rate', rateTask);
register('deleteTask', 'POST', 'v1/tasks/delete', deleteTask);
register('moveTask', 'POST', 'v1/tasks/move', moveTask);
register('taskStarts', 'GET', 'v1/tasks/start', taskStarts);
register('askTaskStart', 'POST', 'v1/tasks/start', askTaskStart);
register('taskStartAck', 'POST', 'v1/tasks/start-ack', taskStartAck);
register('commentOnTask', 'POST', 'v1/tasks/comment', commentOnTask);
register('taskProject', 'GET', 'v1/tasks/project', taskProject);
register('commentOnProject', 'POST', 'v1/tasks/project-comment', commentOnProject);
register('replyOnProject', 'POST', 'v1/tasks/project-reply', replyOnProject);
register('askTaskReview', 'POST', 'v1/tasks/review', askTaskReview);
register('taskReviewLaunchAck', 'POST', 'v1/tasks/review-launch', taskReviewLaunchAck);
register('taskReviewJob', 'GET', 'v1/tasks/review-job', taskReviewJob);
register('answerTaskReview', 'POST', 'v1/tasks/review-answer', answerTaskReview);
register('cancelTaskReview', 'POST', 'v1/tasks/review-cancel', cancelTaskReview);
register('actOnTaskReviewSuggestion', 'POST', 'v1/tasks/review-suggestion', actOnTaskReviewSuggestion);
register('unestimatedTasks', 'GET', 'v1/tasks/unestimated', unestimatedTasks);
register('saveTaskPoints', 'POST', 'v1/tasks/points', saveTaskPoints);
register('askTaskEstimate', 'POST', 'v1/tasks/estimate', askTaskEstimate);
register('taskEstimateDone', 'POST', 'v1/tasks/estimate-done', taskEstimateDone);
register('jevReport', 'GET', 'v1/jev', jevReport);
register('saveJevSettings', 'POST', 'v1/jev/settings', saveJevSettings);
register('addJevRuns', 'POST', 'v1/jev/runs', addJevRuns);

register('listAssets', 'GET', 'v1/assets', listAssets);
register('createAsset', 'POST', 'v1/assets', createAsset);
register('addAssetPart', 'POST', 'v1/assets/part', addAssetPart);
register('finishAsset', 'POST', 'v1/assets/done', finishAsset);
register('updateAsset', 'POST', 'v1/assets/update', updateAsset);
register('deleteAsset', 'POST', 'v1/assets/delete', deleteAsset);
register('assetFromFeedback', 'POST', 'v1/assets/from-feedback', assetFromFeedback);
register('assetFile', 'GET', 'v1/assets/file', assetFile);
register('moveAsset', 'POST', 'v1/assets/move', moveAsset);
register('assetFolder', 'POST', 'v1/assets/folder', assetFolder);
register('assetProject', 'POST', 'v1/assets/project', assetProject);
register('assetVersion', 'POST', 'v1/assets/version', assetVersion);
register('getAssetStorage', 'GET', 'v1/assets/storage', getAssetStorage);
register('saveAssetStorage', 'POST', 'v1/assets/storage', saveAssetStorage);
register('connectDrive', 'GET', 'v1/assets/drive/connect', connectDrive);
register('googleCallback', 'GET', 'v1/assets/drive/callback', googleCallback);
register('youtubeBatches', 'GET', 'v1/youtube/batches', youtubeBatches);
register('startYouTubeBatch', 'POST', 'v1/youtube/batches', startYouTubeBatch);
register('controlYouTubeBatch', 'POST', 'v1/youtube/batches/control', controlYouTubeBatch);
register('youtubePlaylists', 'GET', 'v1/youtube/playlists', youtubePlaylists);
register('youtubeTest', 'POST', 'v1/youtube/test', youtubeTest);
register('askYouTubeScan', 'POST', 'v1/youtube/scan', askYouTubeScan);
register('youtubePcNext', 'POST', 'v1/youtube/pc/next', youtubePcNext);
register('youtubePcScan', 'POST', 'v1/youtube/pc/scan', youtubePcScan);
register('youtubePcBegin', 'POST', 'v1/youtube/pc/begin', youtubePcBegin);
register('youtubePcReport', 'POST', 'v1/youtube/pc/report', youtubePcReport);
register('getYouTube', 'GET', 'v1/assets/youtube', getYouTube);
register('connectYouTube', 'GET', 'v1/assets/youtube/connect', connectYouTube);
register('disconnectYouTube', 'POST', 'v1/assets/youtube/disconnect', disconnectYouTube);
register('defaultYouTube', 'POST', 'v1/assets/youtube/default', defaultYouTube);
register('startYouTubeUpload', 'POST', 'v1/assets/youtube/upload', startYouTubeUpload);
register('sendYouTubePart', 'POST', 'v1/assets/youtube/part', sendYouTubePart);
register('stopYouTubeUpload', 'POST', 'v1/assets/youtube/stop', stopYouTubeUpload);
register('syncDrive', 'POST', 'v1/assets/drive/sync', syncDriveNow);

register('listTestRuns', 'GET', 'v1/tests', listTestRuns);
register('addTestRuns', 'POST', 'v1/tests', addTestRuns);
register('testLog', 'GET', 'v1/tests/log', testLog);
register('addTestLog', 'POST', 'v1/tests/log', addTestLog);
register('addTestCatalog', 'POST', 'v1/tests/catalog', addTestCatalog);
register('listTestCases', 'GET', 'v1/tests/cases', listTestCases);
register('testCase', 'GET', 'v1/tests/case', testCase);
register('setTestDescriptions', 'POST', 'v1/tests/descriptions', setTestDescriptions);
register('describeTests', 'POST', 'v1/tests/describe', describeTests);

register('listBottleneckReports', 'GET', 'v1/bottlenecks', listBottleneckReports);
register('runBottleneckReport', 'POST', 'v1/bottlenecks', runBottleneckReport);
register('deleteBottleneckReport', 'POST', 'v1/bottlenecks/delete', deleteBottleneckReport);

register('listArtifacts', 'GET', 'v1/artifacts', listArtifacts);
register('addArtifacts', 'POST', 'v1/artifacts', addArtifacts);
register('editArtifact', 'POST', 'v1/artifacts/edit', editArtifact);
register('addArtifactComments', 'POST', 'v1/artifacts/comments', addArtifactComments);
register('listConnectors', 'GET', 'v1/connectors', listConnectors);
register('connectorSource', 'GET', 'v1/connectors/source', connectorSource);
register('addConnectorInventory', 'POST', 'v1/connectors/inventory', addConnectorInventory);
register('setConnectorNote', 'POST', 'v1/connectors/note', setConnectorNote);
register('addConnectorInstall', 'POST', 'v1/connectors/install', addConnectorInstall);
register('cancelConnectorInstall', 'POST', 'v1/connectors/install-cancel', cancelConnectorInstall);
register('ackConnectorInstall', 'POST', 'v1/connectors/install-ack', ackConnectorInstall);

register('listKeys', 'GET', 'v1/keys', listKeys);
register('createKey', 'POST', 'v1/keys', createKey);
register('revokeKey', 'POST', 'v1/keys/revoke', revokeKey);

register('listAlerts', 'GET', 'v1/alerts', listAlerts);
register('saveAlert', 'POST', 'v1/alerts', saveAlert);
register('deleteAlert', 'POST', 'v1/alerts/delete', deleteAlert);
register('testAlert', 'POST', 'v1/alerts/test', testAlert);
register('sweepAlerts', 'POST', 'v1/alerts/sweep', sweepAlerts);

register('createFeedback', 'POST', 'v1/feedback', createFeedback);
register('addFeedbackMedia', 'POST', 'v1/feedback/media', addFeedbackMedia);
register('feedbackList', 'GET', 'v1/feedback', feedbackList);
register('feedbackItem', 'GET', 'v1/feedback/item', feedbackItem);
register('feedbackInbox', 'GET', 'v1/feedback/inbox', feedbackInbox);
register('feedbackMedia', 'GET', 'v1/feedback/media', feedbackMedia);
register('feedbackStatus', 'POST', 'v1/feedback/status', feedbackStatus);
register('linkFeedbackTasks', 'POST', 'v1/feedback/link-tasks', linkFeedbackTasks);
register('respondFeedback', 'POST', 'v1/feedback/respond', respondFeedback);
register('closeManyFeedback', 'POST', 'v1/feedback/close-many', closeManyFeedback);
register('feedbackReady', 'POST', 'v1/feedback/ready', feedbackReady);
register('addAnswerMedia', 'POST', 'v1/feedback/answer-media', addAnswerMedia);
register('removeAnswerMedia', 'POST', 'v1/feedback/answer-media/remove', removeAnswerMedia);
// From the page a feedback email links to: the signed link is the only key.
register('linkFeedback', 'GET', 'v1/feedback/link', linkFeedback);
register('linkMedia', 'GET', 'v1/feedback/link/media', linkMedia);
register('linkRespond', 'POST', 'v1/feedback/link/respond', linkRespond);
register('linkAddAnswerMedia', 'POST', 'v1/feedback/link/answer-media', linkAddAnswerMedia);
register('linkRemoveAnswerMedia', 'POST', 'v1/feedback/link/answer-media/remove', linkRemoveAnswerMedia);
// What agentctl versions from before feedback call.
register('createBlocker', 'POST', 'v1/blockers', createFeedback);
register('addBlockerMedia', 'POST', 'v1/blockers/media', addFeedbackMedia);
register('blocker', 'GET', 'v1/blocker', legacyBlocker);

register('agentctlStatus', 'GET', 'v1/agentctl', agentctlStatus);
register('requestAgentctlUpdate', 'POST', 'v1/agentctl/update', requestAgentctlUpdate);
register('claudeReleases', 'GET', 'v1/claude-releases', claudeReleases);
register('requestClaudeCodeUpdate', 'POST', 'v1/claude-releases/update', requestClaudeCodeUpdate);
register('askApprovals', 'POST', 'v1/agentctl/approvals', askApprovals);
register('approvalsAck', 'POST', 'v1/agentctl/approvals-ack', approvalsAck);

register('listChats', 'GET', 'v1/chat', listChats);
register('askChat', 'POST', 'v1/chat', askChat);
register('chatFeedback', 'POST', 'v1/chat/feedback', chatFeedback);
register('deleteChat', 'POST', 'v1/chat/delete', deleteChat);
register('nameChat', 'POST', 'v1/chat/name', nameChat);
register('chatJob', 'GET', 'v1/chat/job', chatJob);
register('answerChat', 'POST', 'v1/chat/answer', answerChat);
register('answerCloud', 'POST', 'v1/chat/cloud', answerCloud);
register('setChatKey', 'POST', 'v1/chat/key', setChatKey);
register('setChatSettings', 'POST', 'v1/chat/settings', setChatSettings);
register('actOnChatChange', 'POST', 'v1/chat/change', actOnChatChange);
register('stopChat', 'POST', 'v1/chat/stop', stopChat);
register('editChat', 'POST', 'v1/chat/edit', editChat);
register('unqueueChat', 'POST', 'v1/chat/unqueue', unqueueChat);
register('sendQueuedChat', 'POST', 'v1/chat/send-queued', sendQueuedChat);
register('addChatMedia', 'POST', 'v1/chat/media', addChatMedia);
register('chatMedia', 'GET', 'v1/chat/media', chatMedia);
register('chatText', 'GET', 'v1/chat/text', chatText);
register('chatPartial', 'POST', 'v1/chat/partial', chatPartial);
register('seenChat', 'POST', 'v1/chat/seen', seenChat);
register('unreadChats', 'GET', 'v1/chat/unread', unreadChats);
register('chatPartialText', 'GET', 'v1/chat/partial', chatPartialText);

register('sendMessage', 'POST', 'v1/messages', sendMessage);
register('inbox', 'POST', 'v1/inbox', inbox);
register('ackMessage', 'POST', 'v1/inbox/ack', ackMessage);
register('reportLive', 'POST', 'v1/messages/live', reportLive);
register('liveOf', 'GET', 'v1/messages/live', liveOf);
