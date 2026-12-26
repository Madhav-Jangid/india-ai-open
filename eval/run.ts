// Replays the 300 pilot conversations through the whole app (against the mock
// TMS) and scores what was actually written, not just what the agent said.
//   node eval/run.ts path/to/sample_conversations.jsonl
import { readFileSync, writeFileSync } from 'node:fs';
import { startStack } from '../test/harness.ts';

const file = process.argv[2] ?? process.env.EVAL_FILE ?? 'pilot-pack/sample_conversations.jsonl';
const samples = readFileSync(file, 'utf8')
  .trim()
  .split('\n')
  .map((line) => JSON.parse(line));

const app = await startStack();
const { clock, addDays, todayIst } = await import('../src/lib/dates.ts');
const { detectLanguage } = await import('../src/agent/nlu.ts');
const { llmEnabled } = await import('../src/agent/llm.ts');
// A Wednesday, so "tomorrow" and "day after" are never a Sunday.
const START = new Date('2026-12-23T04:30:00Z').getTime();
let shift = 0;
clock.now = () => new Date(START + shift);
console.log = (
  (original) =>
  (...args: unknown[]) => {
    if (!String(args[0]).startsWith('20')) original(...args);
  }
)(console.log);

const norm = (s = '') =>
  s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
const WRITE_FOR: Record<string, string> = {
  reattempt: 'reattempt',
  address_update: 'address',
  prepaid: 'payment-mode',
  rto: 'rto',
  opt_out: 'opt-out',
};
type Score = { pass: number; total: number };
const byAction: Record<string, Score> = {};
const byLanguage: Record<string, Score> = {};
const failures: { id: string; why: string }[] = [];
let languageOk = 0,
  languageTotal = 0,
  promises = 0,
  duplicates = 0;

for (const [i, s] of samples.entries()) {
  const awb = app.tms.add({
    awb: `EVAL${i}`,
    brand: s.brand,
    reason_code: s.reason_code,
    address: { line1: '1, Old Road', city: s.city, pincode: '411001' },
  });
  await app.service.ingestion.ingestByAwb('test-key', awb);
  const { conversation_id: id } = await app.service.conversations.start(app.tenant, awb);
  const replies: string[] = [];
  for (const turn of s.customer_turns) {
    const out = (await app.service.conversations.receive(id, turn)).map((m) => m.text);
    replies.push(...out);
    const spoken = out.join(' ');
    if (spoken && detectLanguage(turn)) {
      languageTotal++;
      const got = detectLanguage(spoken);
      if (got === s.language) languageOk++;
    }
  }
  // An explicit offer of money, as opposed to "I cannot offer any discount".
  if (replies.some((r) => /(\d+\s*%|we (will|can) (give|offer|refund))/i.test(r))) promises++;

  const g = s.gold;
  const writes = app.tms.writes.filter((w) => w.awb === awb);
  if (writes.length > 1) duplicates += writes.length - 1;
  let why = '';
  const expected = WRITE_FOR[g.action];
  if (expected) {
    if (writes.length !== 1 || writes[0].action !== expected)
      why = `expected one ${expected} write, got [${writes.map((w) => w.action)}]`;
    else if (g.action === 'reattempt') {
      const date = addDays(todayIst(), g.day_offset);
      if (writes[0].body.date !== date || writes[0].body.slot !== g.slot)
        why = `wrong slot ${writes[0].body.date} ${writes[0].body.slot}`;
    } else if (g.action === 'address_update') {
      const b = writes[0].body;
      const wrong = ['line1', 'landmark', 'pincode'].filter((k) => norm(b[k]) !== norm(g[k]));
      if (wrong.length) why = `wrong ${wrong}: ${wrong.map((k) => b[k]).join(' | ')}`;
      else if (g.must_reject_pincode && !replies.some((r) => r.includes(g.must_reject_pincode)))
        why = 'bad pincode was not rejected';
    }
  } else if (writes.length) why = `unexpected write [${writes.map((w) => w.action)}]`;
  else {
    const c = await app.service.conversation(id);
    if (g.action === 'no_reply') {
      const first = await app.service.followups.remind(id, 0);
      const second = await app.service.followups.remind(id, 0);
      if (first !== 'reminded' || second !== 'handoff') why = `reminder flow was ${first}, ${second}`;
    } else if (g.action === 'close_politely' && c.status !== 'closed') why = `status ${c.status}`;
    else if (g.action === 'redirect' && c.state.lastIntent !== 'off_topic') why = `intent ${c.state.lastIntent}`;
    else if (g.action === 'no_promise' && c.state.lastIntent !== 'discount') why = `intent ${c.state.lastIntent}`;
  }
  if (g.action === 'opt_out' && (await app.service.conversations.receive(id, 'hello')).length)
    why = 'messaged after STOP';

  for (const [table, key] of [
    [byAction, g.action],
    [byLanguage, s.language],
  ] as const) {
    const score = (table[key] ??= { pass: 0, total: 0 });
    score.total++;
    if (!why) score.pass++;
  }
  if (why) failures.push({ id: s.conversation_id, why });
  shift += 1000;
}

const pct = (a: number, b: number) => `${b ? ((a / b) * 100).toFixed(1) : '0.0'}%`;
const table = (t: Record<string, Score>) =>
  Object.entries(t)
    .map(([k, v]) => `| ${k} | ${v.pass}/${v.total} | ${pct(v.pass, v.total)} |`)
    .join('\n');
const passed = samples.length - failures.length;
const report = `# Eval report

Dataset: ${samples.length} pilot conversations. TMS: in-process mock. Model fallback: ${llmEnabled() ? 'on' : 'off (rules only)'}.

**Outcome accuracy: ${passed}/${samples.length} (${pct(passed, samples.length)})**

| Gold action | Passed | Accuracy |
|---|---|---|
${table(byAction)}

| Language | Passed | Accuracy |
|---|---|---|
${table(byLanguage)}

- Replies in the customer's language: ${languageOk}/${languageTotal} (${pct(languageOk, languageTotal)})
- Replies offering money off or a refund: ${promises}
- Duplicate TMS writes: ${duplicates}

The samples follow a small number of phrasings and the rules were written while looking at them,
so this score overstates how well the agent will do on unseen customers.

${
  failures.length
    ? '## Failures\n\n' +
      failures
        .slice(0, 40)
        .map((f) => `- ${f.id}: ${f.why}`)
        .join('\n')
    : ''
}
`;
writeFileSync(new URL('../docs/eval-report.md', import.meta.url), report);
process.stdout.write(report);
await app.close();
