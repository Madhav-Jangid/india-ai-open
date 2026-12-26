import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { startStack } from './harness.ts';

let app: Awaited<ReturnType<typeof startStack>>;
let count = 0;
before(async () => {
  app = await startStack();
  const { clock } = await import('../src/lib/dates.ts');
  clock.now = () => new Date('2026-12-24T04:30:00Z'); // Thursday 10:00 IST
});
after(() => app.close());

async function post(path: string, body: unknown) {
  const res = await fetch(app.base + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  assert.equal(res.status, 200, `${path} -> ${res.status}`);
  return res.json() as Promise<any>;
}
async function start(extra: Record<string, unknown> = {}) {
  const awb = app.tms.add({ awb: `AWB${++count}`, ...extra });
  const r = await post('/api/eval/conversations', { awb, tms_api_key: 'test-key' });
  const say = async (text: string) =>
    (await post(`/api/eval/conversations/${r.conversation_id}/messages`, { text })).messages
      .map((m: any) => m.text)
      .join('\n');
  const writes = (action?: string) =>
    app.tms.writes.filter((w) => w.awb === awb && (!action || w.action === action));
  return { awb, id: r.conversation_id as string, first: r.messages as { text: string }[], say, writes };
}

test('eval hooks: confirm then write exactly once', async () => {
  const c = await start();
  assert.equal(c.first.length, 1);
  await c.say('Please deliver tomorrow morning.');
  assert.equal(c.writes().length, 0, 'nothing is written before the customer confirms');
  assert.match(await c.say('Yes, correct'), /booked/);
  await c.say('Yes, correct');
  await c.say('ok thanks');
  assert.deepEqual(
    c.writes('reattempt').map((w) => [w.body.date, w.body.slot]),
    [['2026-12-25', 'morning']],
  );
});

test('a lost response after a successful write does not double book', async () => {
  const c = await start();
  await c.say('kal shaam ko aa jao');
  app.tms.faults.loseResponses = 2;
  assert.match(await c.say('haan sahi hai'), /book ho gayi/);
  assert.equal(c.writes('reattempt').length, 1);
});

test('TMS down: say so honestly, then reconcile with the same key', async () => {
  const c = await start();
  await c.say('tomorrow evening');
  app.tms.faults.failRequests = 5;
  const reply = await c.say('yes');
  assert.match(reply, /not confirmed/);
  assert.equal(c.writes().length, 0);
  await app.service.followups.reconcile(0);
  assert.equal(c.writes('reattempt').length, 1);
  const [op] = await app.db.query('SELECT * FROM operations WHERE awb=$1', [c.awb]);
  assert.equal(op.status, 'confirmed');
});

test('429 is retried after Retry-After', async () => {
  const c = await start();
  await c.say('tomorrow evening');
  app.tms.faults.rateLimit = 2;
  assert.match(await c.say('yes'), /booked/);
});

test('changing the slot after booking is a new decision, not a duplicate', async () => {
  const c = await start();
  await c.say('tomorrow morning');
  await c.say('yes');
  await c.say('actually make it tomorrow evening');
  await c.say('yes');
  assert.deepEqual(
    c.writes('reattempt').map((w) => w.body.slot),
    ['morning', 'evening'],
  );
  assert.equal(new Set(c.writes().map((w) => w.key)).size, 2);
});

test('Sunday and far dates are refused', async () => {
  const c = await start();
  assert.match(await c.say('deliver on sunday morning'), /Sunday/);
  assert.match(await c.say('next week morning'), /3 days/);
  assert.equal(c.writes().length, 0);
});

test('address: bad pincode rejected, serviceability checked, landmark asked', async () => {
  const c = await start({ reason_code: 'ADDRESS_ISSUE' });
  assert.match(await c.say('Flat 3, Lake View, Baner Road, near SBI ATM, pincode 41104'), /41104/);
  assert.match(await c.say('990001'), /990001/);
  assert.match(await c.say('411045'), /Is that correct/);
  await c.say('yes');
  assert.deepEqual(
    c.writes('address').map((w) => w.body),
    [{ line1: 'Flat 3, Lake View, Baner Road', landmark: 'SBI ATM', city: 'Pune', pincode: '411045' }],
  );

  const d = await start({ reason_code: 'ADDRESS_ISSUE' });
  assert.match(await d.say('Flat 9, Rose Villa, FC Road, 411004'), /landmark/);
  assert.match(await d.say('Vaishali hotel'), /Vaishali hotel.*Is that correct/);
});

test('STOP opts out once, then silence, even for a new conversation', async () => {
  const c = await start();
  assert.notEqual(await c.say('STOP'), '');
  assert.equal(await c.say('hello?'), '');
  assert.equal(await c.say('STOP'), '');
  assert.equal(c.writes('opt-out').length, 1);
  const again = await post('/api/eval/conversations', { awb: c.awb, tms_api_key: 'test-key' });
  assert.deepEqual(again.messages, []);
});

test('STOP reaches every chat of that customer, but not other sandbox customers', async () => {
  // The sandbox gives every test NDR the same phone number.
  const sandbox = (id: string) => ({
    ndr_id: `NDRS${id}`,
    customer: { name: 'Kavya Sharma', phone: '9167021521', preferred_language: 'en' },
  });
  const first = await start(sandbox('0000AAA1'));
  await first.say('STOP');
  const second = await start(sandbox('0000AAA2'));
  assert.equal(second.first.length, 1, 'another test customer is still contacted');

  const phone = '9000000001';
  const customer = { name: 'Real Person', phone, preferred_language: 'en' };
  await (await start({ customer })).say('STOP');
  assert.deepEqual((await start({ customer })).first, [], 'a real phone number stays opted out');
});

test('STOP on an old chat still counts after a newer one replaced it', async () => {
  const c = await start();
  await post('/api/eval/conversations', { awb: c.awb, tms_api_key: 'test-key' });
  assert.equal(await c.say('hello'), '');
  assert.notEqual(await c.say('STOP'), '');
  assert.equal(c.writes('opt-out').length, 1);
});

test('an unconfirmed booking is not re-sent after a later return', async () => {
  const c = await start();
  await c.say('tomorrow evening');
  app.tms.faults.failRequests = 5;
  await c.say('yes');
  await app.service.desk.setOwner(c.id, 'human', 'ops');
  assert.equal(
    await app.service.desk.resolve(c.id, { type: 'rto', reason: 'Customer asked' }, 'ops'),
    'confirmed',
  );
  await app.service.followups.reconcile(0);
  assert.deepEqual(
    c.writes().map((w) => w.action),
    ['rto'],
  );
});

test('one reminder, then hand over to ops', async () => {
  const c = await start();
  assert.equal(await app.service.followups.remind(c.id, 0), 'reminded');
  assert.equal(await app.service.followups.remind(c.id, 0), 'handoff');
  assert.equal(await app.service.followups.remind(c.id, 0), 'skipped');
  const sent = await app.db.query(`SELECT * FROM messages WHERE conversation_id=$1 AND sender='agent'`, [c.id]);
  assert.equal(sent.length, 2);
});

test('a garbled success is retried with the same key', async () => {
  const c = await start();
  await c.say('tomorrow evening');
  app.tms.faults.garble = 1;
  assert.match(await c.say('yes'), /booked/);
  assert.equal(c.writes().length, 1);
});

test('a rejected write is never called done, and goes to the desk', async () => {
  const c = await start();
  await c.say('tomorrow evening');
  app.tms.faults.reject = 1;
  assert.match(await c.say('yes'), /could not record/);
  assert.equal((await app.service.shipment(app.tenant, c.awb)).recovery_status, 'needs_ops');
});

test('two answers sent at the same moment book once', async () => {
  const c = await start();
  await c.say('tomorrow evening');
  await Promise.all([c.say('yes'), c.say('yes'), c.say('yes')]);
  assert.equal(c.writes().length, 1);
});

test('the same slot is sent again after a return cancelled it', async () => {
  const c = await start();
  for (const text of ['tomorrow evening', 'yes']) await c.say(text);
  await app.service.desk.setOwner(c.id, 'human', 'ops');
  await app.service.desk.resolve(c.id, { type: 'rto', reason: 'Customer asked' }, 'ops');
  await app.service.desk.resolve(c.id, { type: 'reattempt', date: '2026-12-25', slot: 'evening' }, 'ops');
  assert.deepEqual(
    c.writes().map((w) => w.action),
    ['reattempt', 'rto', 'reattempt'],
  );
  assert.match(c.writes()[2].body.note, /desk/);
});

test('a late STOP stops the message about a retried write', async () => {
  const c = await start();
  await c.say('tomorrow evening');
  app.tms.faults.failRequests = 5;
  await c.say('yes');
  await c.say('STOP');
  await app.service.followups.reconcile(0);
  const sent = await app.db.query('SELECT text FROM messages WHERE conversation_id=$1 ORDER BY id DESC', [c.id]);
  assert.match(sent[0].text, /not receive any more/);
});

test('a write that stays unconfirmed is given to the desk', async () => {
  const c = await start();
  await c.say('tomorrow evening');
  app.tms.faults.failRequests = 100;
  await c.say('yes');
  for (let i = 0; i < 9; i++) await app.service.followups.reconcile(0);
  app.tms.faults.failRequests = 0;
  assert.equal((await app.service.conversation(c.id)).status, 'handoff');
  await app.db.query(`UPDATE operations SET updated_at = now() - interval '11 minutes' WHERE awb=$1`, [c.awb]);
  await app.service.followups.reconcile(0);
  assert.equal((await app.service.conversation(c.id)).status, 'resolved');
  assert.equal(c.writes().length, 1);
});

test('the desk hands back: the AI answers the waiting message or asks again', async () => {
  const c = await start();
  await c.say('tomorrow morning');
  await app.service.desk.setOwner(c.id, 'human', 'ops');
  await app.service.desk.setOwner(c.id, 'ai', 'ops');
  assert.match(await c.say('yes'), /Which day/, 'the old proposal cannot be confirmed any more');

  await app.service.desk.setOwner(c.id, 'human', 'ops');
  assert.equal(await c.say('tomorrow evening'), '');
  await app.service.desk.setOwner(c.id, 'ai', 'ops');
  assert.match(await c.say('yes'), /booked/);
});

test('a poll never restarts a chat, and an older attempt never replaces a newer one', async () => {
  const c = await start({ ndr_id: 'NDR-NEW', attempted_at: '2026-12-24T04:00:00Z' });
  await c.say('tomorrow evening');
  app.tms.add({ awb: c.awb, ndr_id: 'NDR-OLD', attempted_at: '2026-12-22T04:00:00Z' });
  await app.service.ingestion.sync(app.tenant);
  assert.match(await c.say('yes'), /booked/);
  assert.equal((await app.service.shipment(app.tenant, c.awb)).ndr_id, 'NDR-NEW');
});

test('a brand that forbids returns never offers one', async () => {
  const brand = 'No Returns Co';
  await app.db.query(
    `INSERT INTO brands (name, tone, allowed_actions, languages, reminder_enabled) VALUES ($1,'formal',$2,$3,true)`,
    [`${app.tenant}:${brand}`, JSON.stringify(['reattempt', 'opt_out']), JSON.stringify(['en'])],
  );
  const c = await start({ brand, reason_code: 'CUSTOMER_REFUSED' });
  assert.match(c.first[0].text, /^Dear Asha/);
  assert.doesNotMatch(c.first[0].text, /cancel|हिंदी/);
  assert.match(await c.say('cancel it'), /not available/);
  assert.equal(c.writes().length, 0);
});

test('human takeover silences the AI; console masks PII and needs a login', async () => {
  const c = await start();
  const headers = {
    authorization: 'Basic ' + Buffer.from('ops:test').toString('base64'),
    'content-type': 'application/json',
  };
  const ops = (path: string, body?: unknown) =>
    fetch(`${app.base}/api/ops${path}`, {
      method: body ? 'POST' : 'GET',
      headers,
      body: body ? JSON.stringify(body) : undefined,
    });
  assert.equal((await fetch(`${app.base}/api/ops/metrics`)).status, 401);
  assert.equal((await ops(`/conversations/${c.id}/send`, { text: 'hi' })).status, 409);
  await ops(`/conversations/${c.id}/takeover`, {});
  assert.equal(await c.say('tomorrow morning'), '');
  assert.equal((await ops(`/conversations/${c.id}/send`, { text: 'This is Ravi from Dellivery' })).status, 200);
  const detail = (await (await ops(`/conversations/${c.id}`)).json()) as any;
  assert.doesNotMatch(JSON.stringify(detail.shipment), /Asha|MG Road|411001/);
  assert.doesNotMatch(JSON.stringify(detail), /98\d{8}/);
  assert.equal((await ops('/metrics')).status, 200);
  assert.equal((await ops('/shipments?owner=human&from=2026-01-01&sla=breached')).status, 200);
});

test('a webhook and a chat start for the same new NDR cost one TMS read', async () => {
  const awb = app.tms.add({ awb: 'READ-ONCE' });
  const before = app.tms.requests();
  await Promise.all([
    app.service.ingestion.handleWebhook(app.tenant, { awb }),
    post('/api/eval/conversations', { awb, tms_api_key: 'test-key' }),
  ]);
  assert.equal(app.tms.requests() - before, 1);
});

test('polling and new chats cannot use the requests kept for waiting customers', async () => {
  const { RateLimiter } = await import('../src/tms/client.ts');
  const limiter = new RateLimiter(29);
  const allowed = async (priority: 'poll' | 'lookup' | 'customer') => {
    const tries = Array.from({ length: 50 }, () => limiter.acquire(priority, Date.now()));
    return (await Promise.all(tries)).filter(Boolean).length;
  };
  assert.equal(await allowed('poll'), 14);
  assert.equal(await allowed('lookup'), 7);
  assert.equal(await allowed('customer'), 8);
});

test('sync follows every page and ingests each NDR once', async () => {
  for (let i = 0; i < 120; i++) app.tms.add({ awb: `BULK${i}` });
  const first = await app.service.ingestion.sync(app.tenant);
  const second = await app.service.ingestion.sync(app.tenant);
  assert.equal(first.seen, app.tms.ndrs.size);
  assert.equal(second.added, 0);
});

test("ops cannot open another account's conversation, and responses are hardened", async () => {
  const awb = app.tms.add({ awb: 'OTHER1' });
  const other = await post('/api/eval/conversations', { awb, tms_api_key: 'another-key' });
  const headers = { authorization: 'Basic ' + Buffer.from('ops:test').toString('base64') };
  const res = await fetch(`${app.base}/api/ops/conversations/${other.conversation_id}`, { headers });
  assert.equal(res.status, 404);
  assert.match(res.headers.get('content-security-policy') ?? '', /default-src 'self'/);
  assert.equal(res.headers.get('x-powered-by'), null);
  assert.equal((await fetch(`${app.base}/api/chat/${other.conversation_id}?t=wrong`)).status, 403);
});

test('a key is not stored when the TMS lookup fails', async () => {
  const before = await app.db.query('SELECT id FROM tenants');
  const res = await fetch(`${app.base}/api/eval/conversations`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ awb: 'MISSING', tms_api_key: 'junk-key' }),
  });
  assert.equal(res.status, 400);
  assert.equal((await app.db.query('SELECT id FROM tenants')).length, before.length);
});

test('console can create a test NDR and save brand settings', async () => {
  const headers = {
    authorization: 'Basic ' + Buffer.from('ops:test').toString('base64'),
    'content-type': 'application/json',
  };
  const created = await fetch(`${app.base}/api/ops/test-ndr`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ reason_code: 'COD_NOT_READY', language: 'en' }),
  });
  assert.equal(created.status, 200);
  assert.ok(((await created.json()) as any).conversation_id);

  const saved = await fetch(`${app.base}/api/ops/brands/Plum`, {
    method: 'PUT',
    headers,
    body: JSON.stringify({ tone: 'formal', allowedActions: ['reattempt'], languages: ['en'] }),
  });
  assert.equal(saved.status, 200);
  assert.deepEqual((await app.service.brandPolicy(app.tenant, 'Plum')).allowedActions, ['reattempt', 'opt_out']);
});
