import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

const page = (name: string) => fileURLToPath(new URL(name, import.meta.url));

/**
 * In development, /answer serves answer.html, as the site's routes do in Azure
 * (staticwebapp.config.json). Everything else falls back to the app, as before.
 */
function answerPage(): Plugin {
  return {
    name: 'answer-page',
    configureServer(server) {
      server.middlewares.use((req, _res, next) => {
        if (req.url && /^\/answer(\?|$)/.test(req.url)) req.url = req.url.replace(/^\/answer/, '/answer.html');
        next();
      });
    },
  };
}

// In development the API runs locally under Azure Functions Core Tools (`npm run dev:api`).
// Two pages: the app (index.html), and the answer page feedback emails link to (answer.html),
// which works without signing in.
/** The commit this build is from, shown in the corner of the site; "dev" when git can't say. */
function buildCommit(): string {
  try {
    return execSync('git rev-parse --short HEAD', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || 'dev';
  } catch {
    return 'dev';
  }
}

export default defineConfig({
  plugins: [react(), answerPage()],
  define: {
    // The release version (web/package.json), as announced on the Releases tab.
    __APP_VERSION__: JSON.stringify((JSON.parse(readFileSync(page('package.json'), 'utf8')) as { version?: string }).version ?? '0.0.0'),
    __BUILD_COMMIT__: JSON.stringify(buildCommit()),
    __BUILD_DATE__: JSON.stringify(new Date().toISOString()),
  },
  server: {
    proxy: {
      '/api': 'http://localhost:7071',
    },
  },
  build: {
    rollupOptions: {
      input: {
        main: page('index.html'),
        answer: page('answer.html'),
      },
      output: {
        // Libraries change less often than the app, so they get their own cacheable files.
        manualChunks: {
          react: ['react', 'react-dom', 'react-dom/client', 'react-router'],
          mantine: ['@mantine/core', '@mantine/hooks', '@mantine/notifications'],
          table: ['@tanstack/react-table'],
        },
      },
    },
  },
});
