import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createExpressApp } from './src/server/app.ts';
import { processQueuedEmails, processScheduledReminders } from './src/server/email.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function startServer() {
  const PORT = Number(process.env['PORT'] || 3000);
  const APP_URL = process.env['APP_URL'] || `http://localhost:${PORT}`;
  const app = createExpressApp();

  const isProd = process.env['NODE_ENV'] === 'production';
  let viteServerPromise: Promise<import('vite').ViteDevServer> | null = null;

  if (!isProd) {
    // Initialize Vite dev server in parallel so the HTTP port binds fast on startup
    viteServerPromise = import('vite').then(({ createServer }) =>
      createServer({
        server: { middlewareMode: true },
        appType: 'spa',
      }),
    );

    app.use(async (req, res, next) => {
      try {
        const vite = await viteServerPromise!;
        vite.middlewares(req, res, next);
      } catch (err) {
        next(err);
      }
    });
  } else {
    const expressStatic = (await import('express')).default.static;
    const distPath = path.resolve(__dirname, 'dist');
    app.use(expressStatic(distPath));
    app.get(/^\/(?!api(?:\/|$)).*/, (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  const HOST = process.env['HOST']?.trim();
  const onListening = () => {
    console.log(`CampusPulse server running at http://${HOST || 'localhost'}:${PORT}`);
  };
  const server = HOST ? app.listen(PORT, HOST, onListening) : app.listen(PORT, onListening);

  // Autonomous background worker for scheduled reminders and queued bulk emails
  const schedulerInterval = setInterval(() => {
    void processScheduledReminders(APP_URL).catch((err) => {
      console.error('Background reminder scheduler error:', err);
    });
    void processQueuedEmails().catch((err) => {
      console.error('Background email queue worker error:', err);
    });
  }, 60 * 1000);
  schedulerInterval.unref();

  server.on('error', (err: NodeJS.ErrnoException) => {
    clearInterval(schedulerInterval);
    if (err.code === 'EADDRINUSE') {
      console.error(
        `[CampusPulse] Port ${PORT} is already in use by another terminal. Close that server or run with PORT=${PORT + 1}.`,
      );
      process.exit(1);
    }
    console.error('Server listen error:', err);
    process.exit(1);
  });

  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    clearInterval(schedulerInterval);
    const forceExit = setTimeout(() => process.exit(0), 600);
    forceExit.unref();
    try {
      if (viteServerPromise) {
        const vite = await viteServerPromise.catch(() => null);
        await vite?.close().catch(() => undefined);
      }
      server.closeAllConnections?.();
      server.close(() => process.exit(0));
    } catch {
      process.exit(0);
    }
  };
  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
  process.on('SIGBREAK', () => void shutdown());
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
