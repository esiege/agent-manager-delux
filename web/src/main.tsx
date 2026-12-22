import '@mantine/core/styles.css';
import '@mantine/notifications/styles.css';
import './styles.css';
import './siteTheme.css';

import { MantineProvider } from '@mantine/core';
import { Notifications } from '@mantine/notifications';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router';
import { App } from './App';
import { pruneDrafts } from './lib/useDraft';
import { theme } from './theme';

// After a deploy, an open tab still points at the old build's chunk files, which are gone,
// so opening a lazy page fails and leaves a blank screen. Reload once to pick up the new build;
// the timestamp guard stops a reload loop if the chunk is missing for some other reason.
window.addEventListener('vite:preloadError', (event) => {
  const key = 'chunk-reload-at';
  const last = Number(sessionStorage.getItem(key) ?? 0);
  if (Date.now() - last < 10_000) return;
  sessionStorage.setItem(key, String(Date.now()));
  event.preventDefault();
  window.location.reload();
});

const root = document.getElementById('root');
if (!root) throw new Error('Missing #root element');

// Comment drafts nobody touched in a month go.
pruneDrafts();

createRoot(root).render(
  <StrictMode>
    <MantineProvider theme={theme} defaultColorScheme="auto">
      <Notifications position="top-right" limit={4} />
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </MantineProvider>
  </StrictMode>,
);
