// Metrics and views for the ops console. Personal data is masked here, on the server.
import { config } from '../config.ts';
import { clock } from '../lib/dates.ts';
import { maskAddress, maskName, maskPhone, redact } from '../lib/privacy.ts';
import type { Service } from './index.ts';

const SLA = `interval '30 minutes'`;

// When the TMS last accepted one of these actions for the shipment's current NDR.
// Counting accepted writes keeps a rescue counted after a later STOP or desk close.
const accepted = (types: string) => `(SELECT max(o.created_at) FROM operations o
  WHERE o.tenant=s.tenant AND o.awb=s.awb AND o.status='confirmed' AND o.type IN (${types})
    AND starts_with(o.key, 'ndr:' || s.ndr_id || ':'))`;

// First message about the current failure. A shipment can fail again, and an older
// chat does not count. The 5 minutes allow for clock differences with the TMS.
const FIRST_CONTACT = `LEFT JOIN LATERAL (SELECT min(first_contact_at) AS first_at FROM conversations
  WHERE tenant=s.tenant AND awb=s.awb AND first_contact_at >= s.attempted_at - interval '5 minutes') f ON true`;

// Customers who opted out earlier must not be contacted, so they are never overdue.
const NOT_CONTACTED = `(s.recovery_status='opted_out' AND f.first_at IS NULL)`;

export async function metrics(service: Service, tenant: string) {
  const { db } = service;
  const [s] = await db.query(
    `SELECT count(*)::int AS ndrs,
       count(*) FILTER (WHERE recovery_status='new')::int AS awaiting_contact,
       count(*) FILTER (WHERE recovery_status<>'new' AND NOT not_contacted)::int AS contacted,
       count(*) FILTER (WHERE rescued_at IS NOT NULL OR rto_at IS NOT NULL)::int AS resolved,
       count(*) FILTER (WHERE rescued_at IS NOT NULL AND (rto_at IS NULL OR rto_at < rescued_at))::int AS rescued,
       count(*) FILTER (WHERE rto_at IS NOT NULL AND (rescued_at IS NULL OR rto_at >= rescued_at))::int AS rto,
       count(*) FILTER (WHERE recovery_status='needs_ops')::int AS needs_ops
     FROM (SELECT s.recovery_status, ${NOT_CONTACTED} AS not_contacted,
             ${accepted(`'reattempt','address_update','prepaid'`)} AS rescued_at, ${accepted(`'rto'`)} AS rto_at
           FROM shipments s ${FIRST_CONTACT} WHERE s.tenant=$1) x`,
    [tenant],
  );
  // Abuse closes, opt-outs and desk closes also end a chat, but they are not resolutions.
  const [t] = await db.query(
    `SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM c.resolved_at - c.first_contact_at))
         FILTER (WHERE c.status='resolved') AS median_s,
       avg(extract(epoch FROM c.resolved_at - c.first_contact_at)) FILTER (WHERE c.status='resolved') AS avg_s,
       percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM c.resolved_at - s.attempted_at))
         FILTER (WHERE c.status='resolved' AND c.resolved_at >= s.attempted_at) AS median_from_attempt_s,
       coalesce(sum(c.llm_input),0)::int AS llm_input, coalesce(sum(c.llm_output),0)::int AS llm_output
     FROM conversations c JOIN shipments s USING (tenant, awb) WHERE c.tenant=$1`,
    [tenant],
  );
  // Overdue NDRs that nobody has contacted count as missed, or a backlog would look good.
  const [sla] = await db.query(
    `SELECT count(*) FILTER (WHERE f.first_at <= s.attempted_at + ${SLA})::int AS met,
       count(*) FILTER (WHERE f.first_at IS NOT NULL OR s.attempted_at + ${SLA} < $2)::int AS total
     FROM shipments s ${FIRST_CONTACT} WHERE s.tenant=$1 AND NOT ${NOT_CONTACTED}`,
    [tenant, clock.now()],
  );
  const [w] = await db.query(
    `SELECT count(*) FILTER (WHERE status IN ('unknown','pending'))::int AS unconfirmed,
       count(*) FILTER (WHERE status='failed')::int AS failed FROM operations WHERE tenant=$1`,
    [tenant],
  );
  const [m] = await db.query(
    `SELECT count(*)::int AS sent FROM messages m JOIN conversations c ON c.id=m.conversation_id WHERE c.tenant=$1 AND m.sender<>'customer'`,
    [tenant],
  );

  // The web chat is free. Model tokens used without a rate mean the cost is not known.
  const usedModel = t.llm_input + t.llm_output > 0;
  const ratesSet = !usedModel || Boolean(config.llm.inrPerMillionInput || config.llm.inrPerMillionOutput);
  const cost =
    (t.llm_input * config.llm.inrPerMillionInput + t.llm_output * config.llm.inrPerMillionOutput) / 1e6 +
    m.sent * config.messageCostInr;
  const round = (v: unknown) => (v === null || v === undefined ? null : Math.round(Number(v)));
  return {
    ...s,
    rescued_pct: s.contacted ? Math.round((s.rescued / s.contacted) * 1000) / 10 : 0,
    median_seconds_to_resolve: round(t.median_s),
    average_seconds_to_resolve: round(t.avg_s),
    median_seconds_from_attempt: round(t.median_from_attempt_s),
    sla_30min: sla,
    writes: w,
    messages_sent: m.sent,
    llm_tokens: { input: t.llm_input, output: t.llm_output },
    cost_rates_set: ratesSet,
    estimated_cost_inr: ratesSet ? Math.round(cost * 100) / 100 : null,
    cost_per_rescue_inr: ratesSet && s.rescued ? Math.round((cost / s.rescued) * 100) / 100 : null,
  };
}

const FILTERS: Record<string, string> = {
  reason: 's.reason_code',
  status: 's.recovery_status',
  conversation: 'c.status',
  brand: 's.brand',
  language: 'c.language',
  owner: 'c.owner',
};

const PAGE_SIZE = 50;

// The round trip through Date catches days that do not exist, such as 2026-02-30.
// Postgres rejects those and the year 0000 with an error.
function isDate(value: string): boolean {
  if (!/^\d{4}-\d\d-\d\d$/.test(value) || value < '0001') return false;
  const time = Date.parse(value);
  return !Number.isNaN(time) && new Date(time).toISOString().startsWith(value);
}

export async function shipmentList(service: Service, tenant: string, input: Record<string, unknown>) {
  // A repeated parameter arrives as an array, and Postgres text cannot hold NUL.
  const query: Record<string, string> = {};
  for (const [name, value] of Object.entries(input))
    if (typeof value === 'string') query[name] = value.replaceAll('\0', '').trim();

  const where = ['s.tenant=$1'];
  const params: unknown[] = [tenant];
  const add = (sql: string, value: unknown) => {
    params.push(value);
    where.push(sql.replace('?', `$${params.length}`));
  };
  for (const [name, column] of Object.entries(FILTERS)) if (query[name]) add(`${column} = ?`, query[name]);
  // Escaped so that % and _ are searched for as typed.
  if (query.awb) add('s.awb ILIKE ?', `%${query.awb.replace(/[\\%_]/g, '\\$&')}%`);
  const failedOn = `(s.attempted_at AT TIME ZONE 'Asia/Kolkata')::date`;
  if (isDate(query.from ?? '')) add(`${failedOn} >= ?::date`, query.from);
  if (isDate(query.to ?? '')) add(`${failedOn} <= ?::date`, query.to);
  if (query.sla === 'breached') {
    add(`NOT ${NOT_CONTACTED} AND coalesce(f.first_at, ?) > s.attempted_at + ${SLA}`, clock.now());
  }
  if (query.sla === 'due') {
    add(
      `NOT ${NOT_CONTACTED} AND f.first_at IS NULL
       AND ?::timestamptz BETWEEN s.attempted_at + interval '15 minutes' AND s.attempted_at + ${SLA}`,
      clock.now(),
    );
  }
  const from = `FROM shipments s
     LEFT JOIN LATERAL (SELECT * FROM conversations c WHERE c.tenant=s.tenant AND c.awb=s.awb ORDER BY c.created_at DESC LIMIT 1) c ON true
     ${FIRST_CONTACT}
     WHERE ${where.join(' AND ')}`;
  // Counted first, so a page past the end shows the last page instead of nothing.
  const [{ total }] = await service.db.query(`SELECT count(*)::int AS total ${from}`, params);
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const page = Math.min(pages, Math.max(1, Math.trunc(Number(query.page)) || 1));
  const rows = await service.db.query(
    `SELECT s.awb, s.brand, s.reason_code, s.recovery_status, s.attempted_at, s.customer_name,
       c.id AS conversation_id, c.status AS conversation_status, c.language, c.owner,
       f.first_at AS first_contact_at, c.last_message_at
     ${from}
     ORDER BY c.last_message_at DESC NULLS LAST, s.attempted_at DESC, s.awb
     LIMIT ${PAGE_SIZE} OFFSET ${(page - 1) * PAGE_SIZE}`,
    params,
  );
  const brands = await service.db.query('SELECT DISTINCT brand FROM shipments WHERE tenant=$1 ORDER BY brand', [
    tenant,
  ]);
  return {
    total,
    page,
    pages,
    brands: brands.map((b) => b.brand),
    rows: rows.map(({ customer_name, ...r }) => ({ ...r, customer: maskName(customer_name ?? '') })),
  };
}

// Chat text for the desk. It is redacted like everything else, except for six-digit
// pincodes: the desk needs those to correct an address.
function deskText(text: string): string {
  const pincodes: string[] = [];
  const held = text.replace(/\d[\d\s,.()-]*\d/g, (digits) => {
    // Ten digits left over after the plain phone numbers may be a phone typed in
    // another layout, such as "9876 543210", so nothing in it is shown.
    const rest = digits.replace(/(?<!\d)[6-9]\d{4}[\s-]?\d{5}(?!\d)/g, '');
    if (rest.replace(/\D/g, '').length >= 10) return digits;
    return digits.replace(/(?<!\d)[1-9]\d{5}(?!\d)/g, (pincode) => `\uE000${pincodes.push(pincode) - 1}\uE001`);
  });
  return redact(held).replace(/\uE000(\d+)\uE001/g, (_, index) => pincodes[index] ?? '');
}

export async function conversationDetail(service: Service, id: string) {
  const c = await service.conversation(id);
  const s = await service.shipment(c.tenant, c.awb);
  const { db } = service;
  const messages = await db.query(
    'SELECT sender, text, created_at FROM messages WHERE conversation_id=$1 ORDER BY id',
    [id],
  );
  const events = await db.query(
    'SELECT type, actor, detail, created_at FROM events WHERE tenant=$1 AND awb=$2 ORDER BY id',
    [c.tenant, c.awb],
  );
  const operations = await db.query(
    'SELECT key, type, status, attempts, error, updated_at FROM operations WHERE tenant=$1 AND awb=$2 ORDER BY created_at',
    [c.tenant, c.awb],
  );
  const outcome = c.state.status === 'confirming' ? (c.state.proposal ?? null) : null;
  return {
    id,
    awb: c.awb,
    status: c.status,
    owner: c.owner,
    language: c.language,
    reminder_sent_at: c.reminder_sent_at,
    shipment: {
      brand: s.brand,
      reason_code: s.reason_code,
      courier_remark: redact(s.courier_remark ?? ''),
      attempt_no: s.attempt_no,
      attempted_at: s.attempted_at,
      payment_mode: s.payment_mode,
      cod_amount: s.cod_amount,
      recovery_status: s.recovery_status,
      customer: maskName(s.customer_name ?? ''),
      phone: maskPhone(s.phone ?? ''),
      address: maskAddress(s.address ?? {}),
    },
    outcome: {
      action: c.state.outcome ?? null,
      last_intent: c.state.lastIntent ?? null,
      proposed:
        outcome &&
        JSON.parse(
          redact(JSON.stringify(outcome.type === 'address_update' ? { ...outcome, line1: '[hidden]' } : outcome)),
        ),
    },
    messages: messages.map((m) => ({ ...m, text: deskText(m.text) })),
    events,
    operations: operations.map((o) => ({ ...o, error: redact(o.error ?? '') })),
  };
}
