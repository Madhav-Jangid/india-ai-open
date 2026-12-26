import express, { type NextFunction, type Request, type Response } from 'express';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from '../config.ts';
import { log } from '../lib/privacy.ts';
import { Conflict, NotFound } from '../services/context.ts';
import type { Service } from '../services/index.ts';
import { TmsError } from '../tms/client.ts';
import { chatRoutes } from './chat.ts';
import { evalRoutes } from './eval.ts';
import { opsRoutes } from './ops.ts';
import { opsLogin, rateLimit, securityHeaders, webhookPath } from './security.ts';

const PUBLIC_DIR = fileURLToPath(new URL('../../public', import.meta.url));

export function createApp(service: Service, getTenant: () => string) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(securityHeaders);
  app.use(express.json({ limit: '32kb' }));

  app.get('/healthz', async (_req, res) => {
    await service.db.query('SELECT 1');
    res.json({ ok: true, eval: config.evalEnabled });
  });

  app.post(webhookPath(), rateLimit(120), (req, res) => {
    res.status(202).json({ received: true });
    service.ingestion.handleWebhook(getTenant(), req.body).catch((error) => log('webhook failed', error));
  });

  if (config.evalEnabled) app.use('/api/eval', evalRoutes(service));
  app.use('/api/chat', chatRoutes(service));
  app.use('/api/ops', opsRoutes(service, getTenant));

  // The page asks for the login, so the browser then sends it with every API call.
  app.get(['/', '/index.html'], rateLimit(600), opsLogin, (_req, res) => {
    res.sendFile(join(PUBLIC_DIR, 'index.html'));
  });
  app.use(express.static(PUBLIC_DIR));

  app.use((error: Error, _req: Request, res: Response, _next: NextFunction) => {
    if (error instanceof NotFound) return void res.status(404).json({ error: error.message });
    if (error instanceof Conflict) return void res.status(409).json({ error: error.message });
    const status = (error as { status?: number }).status ?? 500;
    // A parse error quotes the request body, which may hold customer data or a key.
    if (!(error instanceof TmsError) && status < 500)
      return void res.status(status).json({ error: 'bad request' });
    log('request failed', error);
    if (error instanceof TmsError) {
      // A rejected key or AWB is the caller's mistake. Anything else is the TMS.
      const rejected = [400, 401, 403, 404].includes(error.status);
      return void res.status(rejected ? 400 : 502).json({
        error: rejected ? 'the TMS rejected the request' : 'the TMS is not responding, try again',
      });
    }
    res.status(500).json({ error: 'internal error' });
  });

  return app;
}
