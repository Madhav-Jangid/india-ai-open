// The customer chat. A signed token in the link is the only credential.
import { Router } from 'express';
import type { Service } from '../services/index.ts';
import { chatLink, messageText, rateLimit } from './security.ts';

export function chatRoutes(service: Service) {
  const router = Router();

  router.get('/:id', rateLimit(120), chatLink, async (req, res) => {
    const conversation = await service.conversation(String(req.params.id));
    const shipment = await service.shipment(conversation.tenant, conversation.awb);
    const messages = await service.db.query(
      'SELECT sender, text, created_at FROM messages WHERE conversation_id=$1 ORDER BY id',
      [conversation.id],
    );
    res.json({ brand: shipment.brand, messages });
  });

  router.post('/:id/messages', rateLimit(60), chatLink, async (req, res) => {
    const text = messageText(req);
    if (!text) return void res.status(400).json({ error: 'text is required' });
    res.json({ messages: await service.conversations.receive(String(req.params.id), text) });
  });

  return router;
}
