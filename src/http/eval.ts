// The two endpoints used by the competition's automated tests.
import { Router } from 'express';
import type { Service } from '../services/index.ts';
import { messageText, rateLimit } from './security.ts';

export function evalRoutes(service: Service) {
  const router = Router();
  // The grader runs many chats from one address, so chats are limited one by one.
  const perChat = rateLimit(60, (req) => String(req.params.id));

  router.post('/conversations', rateLimit(600), async (req, res) => {
    const { awb, tms_api_key: apiKey } = req.body ?? {};
    if (typeof awb !== 'string' || typeof apiKey !== 'string' || !awb || !apiKey) {
      return void res.status(400).json({ error: 'awb and tms_api_key are required' });
    }
    const tenant = await service.ingestion.ingestByAwb(apiKey, awb);
    res.json(await service.conversations.start(tenant, awb));
  });

  router.post('/conversations/:id/messages', rateLimit(3000), perChat, async (req, res) => {
    const text = messageText(req);
    if (!text) return void res.status(400).json({ error: 'text is required' });
    res.json({ messages: await service.conversations.receive(String(req.params.id), text) });
  });

  return router;
}
