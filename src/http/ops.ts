// The ops console API. Every route here needs the desk login.
import { Router } from 'express';
import { config } from '../config.ts';
import { slotOver, validDates } from '../lib/dates.ts';
import { log } from '../lib/privacy.ts';
import { brandKey, Conflict, NotFound } from '../services/context.ts';
import type { Service } from '../services/index.ts';
import { conversationDetail, metrics, shipmentList } from '../services/reports.ts';
import { TmsError } from '../tms/client.ts';
import { ALL_ACTIONS, ALL_LANGUAGES, SLOTS, type Action } from '../types.ts';
import { chatPath, messageText, opsLogin, rateLimit, requireJson } from './security.ts';

const isText = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '';

// Checks and trims a desk action. Returns the reason as a string when it is invalid.
function readAction(input: any): Action | string {
  switch (input?.type) {
    case 'rto':
      return isText(input.reason) ? { type: 'rto', reason: input.reason.trim() } : 'reason is required';
    case 'prepaid':
      return { type: 'prepaid' };
    case 'reattempt': {
      const { date, slot } = input;
      if (validDates().includes(date) && SLOTS.includes(slot) && !slotOver(date, slot))
        return { type: 'reattempt', date, slot };
      return 'date must be today to 3 days ahead, not Sunday, with a slot that has not passed';
    }
    case 'address_update': {
      const { line1, landmark, city, pincode } = input;
      if (![line1, landmark, city, pincode].every(isText)) return 'line1, landmark, city and pincode are required';
      if (!/^[1-9]\d{5}$/.test(pincode.trim())) return 'pincode must be 6 digits';
      return {
        type: 'address_update',
        line1: line1.trim(),
        landmark: landmark.trim(),
        city: city.trim(),
        pincode: pincode.trim(),
      };
    }
    default:
      return 'unknown action';
  }
}

// Nobody may promise money or free delivery, the desk included. Each clause is
// checked on its own, so "we cannot give a refund" passes and "we cannot come
// today, but you will get a refund" does not.
const CLAUSE_END =
  /[.!?;\n।]+|\b(?:but|however|instead|lekin|magar)\b|लेकिन|ஆனால்|(?:,|\band\b)\s*(?=(?:so|we|i|you|your|they|he)\b)/i;
const OFFER =
  /\b(?:discounts?|refund(?:s|ed|ing)?|cash ?back|coupons?|vouchers?|compensat\w*|money back|waive\w*|free (?:home )?(?:delivery|shipping)|free of (?:cost|charge)|for free|chhoot|chhut|muft|pais[ae] wapas)\b|(?:%|\bpercent|\brs\.?|\brupees|₹\s*\d+|\bflat \d+)\s*off\b|छूट|रिफंड|रिफ़ंड|डिस्काउंट|पैसे वापस|मुफ्त|मुफ़्त|தள்ளுபடி|இலவச|பணத்தைத் திரும்ப/i;
const REFUSED =
  /\b(?:can ?not|can['’]?t|won['’]?t|unable|not(?! (?:to )?worry)|never|no (?:discount|refund|cash ?back|coupon|voucher|compensation|free)\w*|don['’]?t (?:have|offer|give|provide)|nahi|nahin)\b|नहीं|नही|இல்லை|முடியாது/i;
const makesPromise = (text: string) =>
  text.split(CLAUSE_END).some((clause) => OFFER.test(clause) && !REFUSED.test(clause));

// Returns why a brand update is invalid, or null when it is fine.
function brandError({ tone, allowedActions, languages, reminderEnabled }: Record<string, unknown>): string | null {
  const listOf = (value: unknown, known: string[]) =>
    Array.isArray(value) && value.every((item) => known.includes(item));
  if (tone !== undefined && tone !== 'friendly' && tone !== 'formal') return 'tone must be friendly or formal';
  if (allowedActions !== undefined && !listOf(allowedActions, ALL_ACTIONS))
    return `allowedActions must be a list of ${ALL_ACTIONS.join(', ')}`;
  if (languages !== undefined && !(listOf(languages, ALL_LANGUAGES) && (languages as string[]).length))
    return `choose at least one language: ${ALL_LANGUAGES.join(', ')}`;
  if (reminderEnabled !== undefined && typeof reminderEnabled !== 'boolean')
    return 'reminderEnabled must be true or false';
  return null;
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
    res.json(await shipmentList(service, getTenant(), req.query));
  });

  router.get('/conversations/:id', async (req, res) => {
    const id = String(req.params.id);
    res.json({ ...(await conversationDetail(service, id)), chat_path: chatPath(id) });
  });

  router.post('/shipments/:awb/start', async (req, res) => {
    const awb = String(req.params.awb);
    // A new chat would silently replace the one a person is working on.
    const [latest] = await service.db.query(
      'SELECT owner FROM conversations WHERE tenant=$1 AND awb=$2 ORDER BY created_at DESC LIMIT 1',
      [getTenant(), awb],
    );
    if (latest?.owner === 'human') throw new Conflict('a person owns this chat, return it to the AI first');
    const started = await service.conversations.start(getTenant(), awb);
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
    if (makesPromise(text)) {
      return void res.status(400).json({
        error: 'Not sent: nobody can promise a discount, refund or free delivery. You can say it is not possible.',
      });
    }
    await service.desk.reply(String(req.params.id), text, config.opsUser);
    res.json({ ok: true });
  });

  router.post('/conversations/:id/resolve', async (req, res) => {
    // Closing a case takes an explicit null, so a malformed request never closes one.
    const input = req.body?.action;
    if (input === undefined) {
      return void res.status(400).json({ error: 'action is required, null closes the case' });
    }
    const action = input === null ? null : readAction(input);
    if (typeof action === 'string') return void res.status(400).json({ error: action });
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
    const brands = names.map(async ({ brand }) => ({
      name: brand,
      ...(await service.brandPolicy(getTenant(), brand)),
    }));
    res.json(await Promise.all(brands));
  });

  router.put('/brands/:name', async (req, res) => {
    const changes = req.body ?? {};
    const error = brandError(changes);
    if (error) return void res.status(400).json({ error });
    // Fields that are left out keep their current value.
    const brand = String(req.params.name);
    const policy = { ...(await service.brandPolicy(getTenant(), brand)), ...changes };
    // Customers can always opt out, whatever the brand allows.
    const actions = ALL_ACTIONS.filter((action) => action === 'opt_out' || policy.allowedActions.includes(action));
    const chosen = ALL_LANGUAGES.filter((language) => policy.languages.includes(language));
    await service.db.query(
      `INSERT INTO brands (name, tone, allowed_actions, languages, reminder_enabled) VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (name) DO UPDATE SET tone=$2, allowed_actions=$3, languages=$4, reminder_enabled=$5`,
      [
        brandKey(getTenant(), brand),
        policy.tone,
        JSON.stringify(actions),
        JSON.stringify(chosen),
        policy.reminderEnabled,
      ],
    );
    res.json({ ok: true });
  });

  return router;
}
