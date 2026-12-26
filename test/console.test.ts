// The ops console API: what the desk may do, and what the numbers count.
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

async function ops(path: string, body?: unknown, method = body === undefined ? 'GET' : 'POST') {
  const res = await fetch(`${app.base}/api/ops${path}`, {
    method,
    headers: {
      authorization: 'Basic ' + Buffer.from('ops:test').toString('base64'),
      'content-type': 'application/json',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, data: (await res.json()) as any };
}

async function chat(extra: Record<string, unknown> = {}) {
  const attempted_at = '2026-12-24T04:20:00Z';
  const awb = app.tms.add({ awb: `OPS${++count}`, attempted_at, ...extra });
  await app.service.ingestion.ingestByAwb('test-key', awb);
  const { conversation_id: id } = await app.service.conversations.start(app.tenant, awb);
  return {
    awb,
    id,
    path: `/conversations/${id}`,
    say: (text: string) => app.service.conversations.receive(id, text),
  };
}

test('the desk cannot promise money, but can say no to it', async () => {
  const c = await chat();
  await ops(`${c.path}/takeover`, {});
  for (const text of ['You will get a refund', 'We can give 10% off', 'डिस्काउंट मिल जाएगा']) {
    assert.equal((await ops(`${c.path}/send`, { text })).status, 400, text);
  }
  for (const text of ['We cannot give a refund', 'Discount nahi milega', 'We will come tomorrow']) {
    assert.equal((await ops(`${c.path}/send`, { text })).status, 200, text);
  }
});

test('a desk outcome is checked, written once and told to the customer', async () => {
  const c = await chat();
  const resolve = (action: unknown) => ops(`${c.path}/resolve`, { action });
  assert.equal((await resolve({ type: 'prepaid' })).status, 409, 'take over first');
  await ops(`${c.path}/takeover`, {});
  assert.equal((await ops(`${c.path}/resolve`, {})).status, 400, 'a missing action never closes a case');
  assert.equal((await resolve({ type: 'reattempt', date: '2026-12-27', slot: 'morning' })).status, 400, 'Sunday');
  assert.equal((await resolve({ type: 'rto', reason: ' ' })).status, 400);

  const address = { type: 'address_update', line1: 'Flat 9, FC Road', landmark: 'Vaishali', city: 'Pune' };
  assert.equal((await resolve({ ...address, pincode: '41100' })).status, 400);
  assert.equal((await resolve({ ...address, pincode: '990001' })).status, 409, 'not serviceable');
  assert.equal((await resolve({ ...address, pincode: '411004' })).data.status, 'confirmed');
  assert.equal(app.tms.writes.filter((write) => write.awb === c.awb).length, 1);

  const { data } = await ops(c.path);
  assert.match(data.messages.at(-1).text, /address has been updated/);
  assert.equal(data.events.at(-1).type, 'resolved_by_desk');
});

test('a write the TMS rejects is reported as rejected', async () => {
  const c = await chat();
  await ops(`${c.path}/takeover`, {});
  app.tms.faults.reject = 1;
  const { data } = await ops(`${c.path}/resolve`, { action: { type: 'prepaid' } });
  assert.equal(data.status, 'failed');
  const detail = (await ops(c.path)).data;
  assert.equal(detail.events.at(-1).type, 'desk_action_failed');
  assert.match(detail.operations[0].error, /BAD_DATE/);
});

test('the desk sees the pincode it needs, but never a phone number', async () => {
  const c = await chat();
  await c.say('Flat 9, FC Road, near Vaishali, 411004, call 98765 43210');
  const text = JSON.stringify((await ops(c.path)).data.messages);
  assert.match(text, /411004/);
  assert.doesNotMatch(text, /98765|43210/);
});

test('metrics count what the TMS accepted, and overdue shipments as missed', async () => {
  const before = (await ops('/metrics')).data;
  const booked = await chat();
  await booked.say('tomorrow evening');
  await booked.say('yes');
  await booked.say('STOP');
  const late = app.tms.add({ awb: 'LATE1', attempted_at: '2026-12-24T01:00:00Z' });
  await app.service.ingestion.ingestByAwb('test-key', late);

  const { data } = await ops('/metrics');
  assert.equal(data.rescued, before.rescued + 1, 'a later STOP does not undo the rescue');
  assert.equal(data.sla_30min.total, before.sla_30min.total + 2);
  assert.equal(data.sla_30min.met, before.sla_30min.met + 1);
  assert.equal(data.cost_per_rescue_inr, 0, 'the web chat is free and no model was used');
  assert.deepEqual(
    (await ops('/shipments?sla=breached')).data.rows.map((row: any) => row.awb),
    ['LATE1'],
  );
});

test('odd filters and brand settings are handled', async () => {
  for (const query of ['from=2026-13-45', 'to=2026-02-30', 'awb=%00', 'page=99', 'page=x']) {
    assert.equal((await ops(`/shipments?${query}`)).status, 200, query);
  }
  assert.equal((await ops('/shipments?awb=%25')).data.total, 0, '% is searched for as typed');

  assert.equal((await ops('/brands/Plum', { allowedActions: 5 }, 'PUT')).status, 400);
  assert.equal((await ops('/brands/Plum', { languages: [] }, 'PUT')).status, 400);
  assert.equal((await ops('/brands/Plum', { tone: 'formal' }, 'PUT')).status, 200);
  const [plum] = (await ops('/brands')).data.filter((brand: any) => brand.name === 'Plum');
  assert.equal(plum.tone, 'formal');
  assert.equal(plum.allowedActions.length, 5, 'settings left out keep their value');
});
