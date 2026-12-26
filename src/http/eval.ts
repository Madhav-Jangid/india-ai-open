// The two endpoints used by the competition's automated tests.
import { Router } from 'express';
import type { Service } from '../services/index.ts';
import { messageText, rateLimit } from './security.ts';

export function evalRoutes(service: Service) {
  const router = Router();

  router.post('/conversations', rateLimit(120), async (req, res) => {
    const { awb, tms_api_key: apiKey } = req.body ?? {};
    if (typeof awb !== 'string' || typeof apiKey !== 'string' || !awb || !apiKey) {
      return void res.status(400).json({ error: 'awb and tms_api_key are required' });
    }
    const tenant = await service.ingestion.ingestByAwb(apiKey, awb);
    res.json(await service.conversations.start(tenant, awb));
  });

  router.post('/conversations/:id/messages', rateLimit(240), async (req, res) => {
    const text = messageText(req);
    if (!text) return void res.status(400).json({ error: 'text is required' });
    res.json({ messages: await service.conversations.receive(String(req.params.id), text) });
  });

  return router;
}
