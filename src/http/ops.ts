// The ops console API. Every route here needs the desk login.
import { Router } from 'express';
import { config } from '../config.ts';
import { dateProblem, slotOver } from '../lib/dates.ts';
import { log } from '../lib/privacy.ts';
import { NotFound } from '../services/context.ts';
import type { Service } from '../services/index.ts';
import { conversationDetail, metrics, shipmentList } from '../services/reports.ts';
import { TmsError } from '../tms/client.ts';
import { ALL_ACTIONS, ALL_LANGUAGES, SLOTS, type Action } from '../types.ts';
import { chatPath, messageText, opsLogin, rateLimit, requireJson } from './security.ts';

// Returns why a desk action is invalid, or null when it is fine.
function actionError(action: Action): string | null {
  switch (action.type) {
    case 'rto':
      return typeof action.reason === 'string' ? null : 'reason is required';
    case 'prepaid':
      return null;
    case 'reattempt': {
      const validDate = /^\d{4}-\d\d-\d\d$/.test(action.date) && !dateProblem(action.date);
      if (validDate && SLOTS.includes(action.slot) && !slotOver(action.date, action.slot)) return null;
      return 'date must be today to 3 days ahead, not Sunday, with a slot that has not passed';
    }
    case 'address_update': {
      const fields = [action.line1, action.landmark, action.city, action.pincode];
      const complete = fields.every((field) => typeof field === 'string' && field);
      return complete ? null : 'line1, landmark, city and pincode are required';
    }
    default:
      return 'unknown action';
  }
}

export function opsRoutes(service: Service, getTenant: () => string) {
  const router = Router();
  router.use(rateLimit(600), opsLogin, requireJson);

  // The desk can only open conversations that belong to its own TMS account.
  router.param('id', async (_req, _res, next, id) => {
    const conversation = await service.conversation(id);
    if (conversation.tenant !== getTenant()) throw new NotFound('unknown conversation');
    next();
  });

  router.get('/metrics', async (_req, res) => {
    res.json(await metrics(service, getTenant()));
  });

  router.get('/shipments', async (req, res) => {
    res.json(await shipmentList(service, getTenant(), req.query as Record<string, string>));
  });

  router.get('/conversations/:id', async (req, res) => {
    const id = String(req.params.id);
    res.json({ ...(await conversationDetail(service, id)), chat_path: chatPath(id) });
  });

  router.post('/shipments/:awb/start', async (req, res) => {
    const started = await service.conversations.start(getTenant(), String(req.params.awb));
    res.json({ ...started, chat_path: chatPath(started.conversation_id) });
  });

  router.post('/conversations/:id/takeover', async (req, res) => {
    await service.desk.setOwner(String(req.params.id), 'human', config.opsUser);
    res.json({ ok: true });
  });

  router.post('/conversations/:id/release', async (req, res) => {
    await service.desk.setOwner(String(req.params.id), 'ai', config.opsUser);
    res.json({ ok: true });
  });

  router.post('/conversations/:id/send', async (req, res) => {
    const text = messageText(req);
    if (!text) return void res.status(400).json({ error: 'text is required' });
    await service.desk.reply(String(req.params.id), text, config.opsUser);
    res.json({ ok: true });
  });

  router.post('/conversations/:id/resolve', async (req, res) => {
    const action: Action | null = req.body?.action ?? null;
    const error = action && actionError(action);
    if (error) return void res.status(400).json({ error });
    res.json({ status: await service.desk.resolve(String(req.params.id), action, config.opsUser) });
  });

  // Demo helper: applies the no-reply rule now instead of waiting for the timer.
  router.post('/conversations/:id/no-reply', async (req, res) => {
    res.json({ result: await service.followups.remind(String(req.params.id), 0) });
  });

  router.post('/test-ndr', async (req, res) => {
    const { reason_code, language, customer_name } = req.body ?? {};
    const tenant = getTenant();
    const tms = await service.tmsFor(tenant);
    const created = await tms.createSandboxNdr({
      reason_code,
      language: language || undefined,
      customer_name: customer_name || 'Demo Customer',
    });
    const awb = created?.awb ?? created?.ndr?.awb ?? created?.data?.awb;
    if (!awb) throw new TmsError('sandbox did not return an AWB', 502, false);

    await service.ingestion.handleWebhook(tenant, { awb });
    const [latest] = await service.db.query(
      'SELECT id FROM conversations WHERE tenant=$1 AND awb=$2 ORDER BY created_at DESC LIMIT 1',
      [tenant, awb],
    );
    res.json({ awb, conversation_id: latest.id, chat_path: chatPath(latest.id) });
  });

  router.post('/sync', async (_req, res) => {
    service.ingestion.sync(getTenant()).then(
      (result) => log('manual sync', result),
      (error) => log('sync failed', error),
    );
    res.status(202).json({ started: true });
  });

  router.get('/brands', async (_req, res) => {
    const names = await service.db.query('SELECT DISTINCT brand FROM shipments WHERE tenant=$1 ORDER BY brand', [
      getTenant(),
    ]);
    const brands = names.map(async ({ brand }) => ({ name: brand, ...(await service.brandPolicy(brand)) }));
    res.json(await Promise.all(brands));
  });

  router.put('/brands/:name', async (req, res) => {
    const { tone, allowedActions, languages, reminderEnabled } = req.body ?? {};
    // Customers can always opt out, whatever the brand allows.
    const actions = ALL_ACTIONS.filter((action) => action === 'opt_out' || allowedActions?.includes(action));
    const chosen = ALL_LANGUAGES.filter((language) => languages?.includes(language));
    await service.db.query(
      `INSERT INTO brands (name, tone, allowed_actions, languages, reminder_enabled) VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (name) DO UPDATE SET tone=$2, allowed_actions=$3, languages=$4, reminder_enabled=$5`,
      [
        req.params.name,
        tone === 'formal' ? 'formal' : 'friendly',
        JSON.stringify(actions),
        JSON.stringify(chosen.length ? chosen : ['en']),
        reminderEnabled !== false,
      ],
    );
    res.json({ ok: true });
  });

  return router;
}
