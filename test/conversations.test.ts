// Runs every conversation in conversations.txt through the whole app and compares
// what reached the TMS.
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { startStack } from './harness.ts';
import type { Write } from './mock-tms.ts';

const REASONS: Record<string, string> = {
  N: 'CUSTOMER_NOT_REACHABLE',
  A: 'ADDRESS_ISSUE',
  F: 'FUTURE_DELIVERY_REQUESTED',
  R: 'CUSTOMER_REFUSED',
  C: 'COD_NOT_READY',
};

type Case = { line: string; reason: string; now: Date; language: string; expected: string; turns: string[] };
const sections = new Map<string, Case[]>();
let section = '';
for (const line of readFileSync(new URL('conversations.txt', import.meta.url), 'utf8').split('\n')) {
  if (line.startsWith('# ')) section = line.slice(2);
  if (!line || line.startsWith('#')) continue;
  const [start, language, expected, ...messages] = line.split(';');
  const [reason, time = '2026-12-23T10:00'] = start.split('@');
  const turns = messages
    .join(';')
    .split('||')
    .map((turn) => turn.trim());
  const now = new Date(`${time}:00+05:30`);
  sections.set(section, [...(sections.get(section) ?? []), { line, reason, now, language, expected, turns }]);
}

let app: Awaited<ReturnType<typeof startStack>>;
let dates: typeof import('../src/lib/dates.ts');
let count = 0;
before(async () => {
  app = await startStack();
  dates = await import('../src/lib/dates.ts');
});
after(() => app.close());

function describe({ action, body }: Write): string {
  if (action === 'reattempt') {
    const days = (Date.parse(body.date) - Date.parse(dates.todayIst())) / 86_400_000;
    return `re:${days}:${body.slot}`;
  }
  if (action === 'address') return `addr:${body.line1}|${body.landmark}|${body.city}|${body.pincode}`;
  return { 'payment-mode': 'pre', 'opt-out': 'stop' }[action] ?? action;
}

async function run({ reason, now, turns }: Case) {
  dates.clock.now = () => now;
  const address = { line1: '1, Old Road', city: 'Pune', pincode: '411001' };
  const awb = app.tms.add({ awb: `CASE${++count}`, reason_code: REASONS[reason], address });
  await app.service.ingestion.ingestByAwb('test-key', awb);
  const { conversation_id: id } = await app.service.conversations.start(app.tenant, awb);
  for (const turn of turns) await app.service.conversations.receive(id, turn);
  const { status, language } = await app.service.conversation(id);
  const writes = app.tms.writes.filter((write) => write.awb === awb).map(describe);
  return { writes: writes.join('+'), status, language };
}

for (const [name, cases] of sections) {
  test(name, async () => {
    for (const item of cases) {
      const { writes, status, language } = await run(item);
      const [none, allowed] = item.expected.split('none/');
      if (none === '' && allowed) {
        assert.equal(writes, '', item.line);
        assert.ok(allowed.split(',').includes(status), `${item.line}\n  ended as ${status}`);
      } else assert.equal(writes.toLowerCase(), item.expected.toLowerCase(), item.line);
      if (item.language !== 'x') assert.equal(language, item.language, item.line);
    }
  });
}
