import { lazy, Suspense } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router';
import { AppLayout } from './components/AppLayout';
import { AuthGate } from './components/AuthGate';
import { TableSkeleton } from './components/States';
import { AgentDetailPage } from './pages/AgentDetailPage';
import { AgentsPage } from './pages/AgentsPage';
import { DashboardPage } from './pages/DashboardPage';
import { NewProjectPage } from './pages/NewProjectPage';
import { KeysPage } from './pages/KeysPage';
import { NotFoundPage } from './pages/NotFoundPage';
import { OverviewPage } from './pages/OverviewPage';
import { SettingsPage } from './pages/SettingsPage';
import { YouTubeConnectedPage } from './pages/YouTubeConnectedPage';

// The Markdown renderer is only needed on the Instructions, Feedback and Releases tabs.
// The charts are only needed on the Reporting and Runtime tabs.
const ReportingPage = lazy(() => import('./pages/ReportingPage').then((m) => ({ default: m.ReportingPage })));
const PerformancePage = lazy(() => import('./pages/PerformancePage').then((m) => ({ default: m.PerformancePage })));
const PerfSessionPage = lazy(() => import('./pages/PerfSessionPage').then((m) => ({ default: m.PerfSessionPage })));
const CrashesPage = lazy(() => import('./pages/CrashesPage').then((m) => ({ default: m.CrashesPage })));
const CrashPage = lazy(() => import('./pages/CrashesPage').then((m) => ({ default: m.CrashPage })));
const FeedbackPage = lazy(() => import('./pages/FeedbackPage').then((m) => ({ default: m.FeedbackPage })));
const ReleasesPage = lazy(() => import('./pages/ReleasesPage').then((m) => ({ default: m.ReleasesPage })));
const LoopsPage = lazy(() => import('./pages/LoopsPage').then((m) => ({ default: m.LoopsPage })));
const BottlenecksPage = lazy(() => import('./pages/BottlenecksPage').then((m) => ({ default: m.BottlenecksPage })));
const ConnectorsPage = lazy(() => import('./pages/ConnectorsPage').then((m) => ({ default: m.ConnectorsPage })));
const TestsPage = lazy(() => import('./pages/TestsPage').then((m) => ({ default: m.TestsPage })));
const ArtifactsPage = lazy(() => import('./pages/ArtifactsPage').then((m) => ({ default: m.ArtifactsPage })));
const YouTubeBatchPage = lazy(() => import('./pages/YouTubeBatchPage').then((m) => ({ default: m.YouTubeBatchPage })));
const AssetsPage = lazy(() => import('./pages/AssetsPage').then((m) => ({ default: m.AssetsPage })));
const RetrosPage = lazy(() => import('./pages/RetrosPage').then((m) => ({ default: m.RetrosPage })));
const LocksPage = lazy(() => import('./pages/LocksPage').then((m) => ({ default: m.LocksPage })));
const SubscriptionsPage = lazy(() => import('./pages/SubscriptionsPage').then((m) => ({ default: m.SubscriptionsPage })));
const TasksPage = lazy(() => import('./pages/TasksPage').then((m) => ({ default: m.TasksPage })));
const TaskPage = lazy(() => import('./pages/TaskPage').then((m) => ({ default: m.TaskPage })));
const ChatPage = lazy(() => import('./pages/ChatPage').then((m) => ({ default: m.ChatPage })));
const InstructionsPage = lazy(() => import('./pages/InstructionsPage').then((m) => ({ default: m.InstructionsPage })));

/** The Feedback tab was Blockers: old alert links (/blockers?id=…) land on the same request. */
/** Crashes moved under the Runtime tab: /crashes and /crashes/crash?id=… land in the same place. */
function CrashesRedirect() {
  const { pathname, search } = useLocation();
  return <Navigate to={`${pathname.endsWith('/crash') ? '/performance/crash' : '/performance/crashes'}${search}`} replace />;
}

function BlockersRedirect() {
  const { search } = useLocation();
  return <Navigate to={`/feedback${search}`} replace />;
}

export function App() {
  return (
    <AuthGate>
      <Routes>
        <Route element={<AppLayout />}>
          <Route index element={<OverviewPage />} />
          <Route path="dashboard" element={<DashboardPage />} />
          <Route
            path="chat"
            element={
              <Suspense fallback={<TableSkeleton rows={6} />}>
                <ChatPage />
              </Suspense>
            }
          />
          <Route
            path="tasks"
            element={
              <Suspense fallback={<TableSkeleton rows={10} />}>
                <TasksPage />
              </Suspense>
            }
          />
          <Route
            path="tasks/task"
            element={
              <Suspense fallback={<TableSkeleton rows={10} />}>
                <TaskPage />
              </Suspense>
            }
          />
          <Route
            path="feedback"
            element={
              <Suspense fallback={<TableSkeleton rows={10} />}>
                <FeedbackPage />
              </Suspense>
            }
          />
          <Route path="blockers" element={<BlockersRedirect />} />
          <Route
            path="releases"
            element={
              <Suspense fallback={<TableSkeleton rows={10} />}>
                <ReleasesPage />
              </Suspense>
            }
          />
          <Route
            path="artifacts"
            element={
              <Suspense fallback={<TableSkeleton rows={10} />}>
                <ArtifactsPage />
              </Suspense>
            }
          />
          <Route
            path="assets"
            element={
              <Suspense fallback={<TableSkeleton rows={10} />}>
                <AssetsPage />
              </Suspense>
            }
          />
          <Route path="youtube-connected" element={<YouTubeConnectedPage />} />
          <Route
            path="assets/youtube"
            element={
              <Suspense fallback={<TableSkeleton rows={10} />}>
                <YouTubeBatchPage />
              </Suspense>
            }
          />
          <Route
            path="retros"
            element={
              <Suspense fallback={<TableSkeleton rows={10} />}>
                <RetrosPage />
              </Suspense>
            }
          />
          <Route
            path="loops"
            element={
              <Suspense fallback={<TableSkeleton rows={10} />}>
                <LoopsPage />
              </Suspense>
            }
          />
          <Route
            path="locks"
            element={
              <Suspense fallback={<TableSkeleton rows={10} />}>
                <LocksPage />
              </Suspense>
            }
          />
          {/* The Events tab is gone: old alert links land on its shutdowns, now in Settings. */}
          <Route path="events" element={<Navigate to="/settings#shutdown" replace />} />
          <Route
            path="subscriptions"
            element={
              <Suspense fallback={<TableSkeleton rows={6} />}>
                <SubscriptionsPage />
              </Suspense>
            }
          />
          <Route
            path="reporting"
            element={
              <Suspense fallback={<TableSkeleton rows={10} />}>
                <ReportingPage />
              </Suspense>
            }
          />
          <Route
            path="performance"
            element={
              <Suspense fallback={<TableSkeleton rows={10} />}>
                <PerformancePage />
              </Suspense>
            }
          />
          <Route
            path="performance/session"
            element={
              <Suspense fallback={<TableSkeleton rows={10} />}>
                <PerfSessionPage />
              </Suspense>
            }
          />
          <Route
            path="performance/crashes"
            element={
              <Suspense fallback={<TableSkeleton rows={10} />}>
                <CrashesPage />
              </Suspense>
            }
          />
          <Route
            path="performance/crash"
            element={
              <Suspense fallback={<TableSkeleton rows={10} />}>
                <CrashPage />
              </Suspense>
            }
          />
          {/* Crashes had a tab of their own; links in Feedback items sent then still work. */}
          <Route path="crashes" element={<CrashesRedirect />} />
          <Route path="crashes/crash" element={<CrashesRedirect />} />
          <Route path="agents" element={<AgentsPage />} />
          <Route path="agents/detail" element={<AgentDetailPage />} />
          <Route
            path="instructions"
            element={
              <Suspense fallback={<TableSkeleton rows={10} />}>
                <InstructionsPage />
              </Suspense>
            }
          />
          <Route
            path="bottlenecks"
            element={
              <Suspense fallback={<TableSkeleton rows={10} />}>
                <BottlenecksPage />
              </Suspense>
            }
          />
          <Route
            path="tests"
            element={
              <Suspense fallback={<TableSkeleton rows={10} />}>
                <TestsPage />
              </Suspense>
            }
          />
          <Route
            path="connectors"
            element={
              <Suspense fallback={<TableSkeleton rows={10} />}>
                <ConnectorsPage />
              </Suspense>
            }
          />
          <Route path="new-project" element={<NewProjectPage />} />
          <Route path="keys" element={<KeysPage />} />
          <Route path="settings" element={<SettingsPage />} />
          <Route path="*" element={<NotFoundPage />} />
        </Route>
      </Routes>
    </AuthGate>
  );
}
