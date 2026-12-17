import express, { type Request, type Response, type NextFunction } from 'express';
import { createApiRouter } from './routes.ts';

function isAllowedOriginHeader(req: Request, originHeader: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(originHeader);
  } catch {
    return false;
  }

  const allowedHosts = new Set<string>();
  const requestHost = String(req.headers['x-forwarded-host'] || req.get('host') || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  if (requestHost) allowedHosts.add(requestHost);

  const appUrl = process.env['APP_URL']?.trim();
  if (appUrl) {
    try {
      allowedHosts.add(new URL(appUrl).host.toLowerCase());
    } catch {
      // Ignore invalid APP_URL
    }
  }

  const vercelUrl = process.env['VERCEL_URL']?.trim();
  if (vercelUrl) {
    allowedHosts.add(vercelUrl.toLowerCase());
  }

  return allowedHosts.has(parsed.host.toLowerCase());
}

/**
 * Shared hardened Express application used by both local Node/Vite server (`server.ts`)
 * and Vercel Serverless (`api/index.js`).
 */
export function createExpressApp(): express.Express {
  const app = express();

  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use(express.json({ limit: '6mb' }));
  app.use(express.urlencoded({ extended: true, limit: '6mb' }));

  app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
    const bodyErr = err as { status?: number; type?: string } | null;
    if (bodyErr?.type === 'entity.too.large' || bodyErr?.status === 413) {
      res.status(413).json({
        error: 'Uploaded image or request payload is too large. Please upload an image under 3 MB.',
      });
      return;
    }
    if (err instanceof SyntaxError && bodyErr?.status === 400) {
      res.status(400).json({ error: 'Invalid JSON payload submitted.' });
      return;
    }
    next(err);
  });

  // Baseline HTTP security headers
  app.use((req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'geolocation=(self), camera=(), microphone=()');

    const forwardedProto = String(req.headers['x-forwarded-proto'] || '').toLowerCase();
    if (req.secure || forwardedProto.split(',')[0].trim() === 'https') {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    next();
  });

  // Same-origin CSRF guard on state-changing /api requests that carry a browser Origin
  app.use('/api', (req: Request, res: Response, next: NextFunction) => {
    const method = req.method.toUpperCase();
    if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
      next();
      return;
    }
    if (req.path === '/webhooks/inbound-email' || req.path.startsWith('/webhooks/payment/')) {
      next();
      return;
    }

    const origin = req.headers.origin;
    if (typeof origin === 'string' && origin.length > 0 && !isAllowedOriginHeader(req, origin)) {
      res.status(403).json({ error: 'Cross-origin request rejected.' });
      return;
    }
    next();
  });

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({ ok: true, timestamp: new Date().toISOString() });
  });

  app.use('/api', createApiRouter());

  return app;
}
