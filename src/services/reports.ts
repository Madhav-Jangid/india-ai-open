// Metrics and views for the ops console. Personal data is masked here, on the server.
import { config } from '../config.ts';
import { maskAddress, maskName, maskPhone, redact } from '../lib/privacy.ts';
import type { Service } from './index.ts';

const RESCUED = `('reattempt_booked','address_updated','prepaid')`;

export async function metrics(service: Service, tenant: string) {
  const { db } = service;
  const [s] = await db.query(
    `SELECT count(*)::int AS ndrs,
       count(*) FILTER (WHERE recovery_status='new')::int AS awaiting_contact,
       count(*) FILTER (WHERE recovery_status<>'new')::int AS contacted,
       count(*) FILTER (WHERE recovery_status IN ${RESCUED} OR recovery_status='rto')::int AS resolved,
       count(*) FILTER (WHERE recovery_status IN ${RESCUED})::int AS rescued,
       count(*) FILTER (WHERE recovery_status='rto')::int AS rto,
       count(*) FILTER (WHERE recovery_status='needs_ops')::int AS needs_ops
     FROM shipments WHERE tenant=$1`,
    [tenant],
  );
  const [t] = await db.query(
    `SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM c.resolved_at - c.first_contact_at)) AS median_s,
       avg(extract(epoch FROM c.resolved_at - c.first_contact_at)) AS avg_s,
       percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM c.resolved_at - s.attempted_at)) AS median_from_attempt_s,
       coalesce(sum(c.llm_input),0)::int AS llm_input, coalesce(sum(c.llm_output),0)::int AS llm_output
     FROM conversations c JOIN shipments s USING (tenant, awb) WHERE c.tenant=$1`,
    [tenant],
  );
  const [sla] = await db.query(
    `SELECT count(*) FILTER (WHERE f.first_at <= s.attempted_at + interval '30 minutes')::int AS met, count(*)::int AS total
     FROM shipments s JOIN (SELECT tenant, awb, min(first_contact_at) AS first_at FROM conversations GROUP BY tenant, awb) f USING (tenant, awb)
     WHERE s.tenant=$1 AND f.first_at IS NOT NULL`,
    [tenant],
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
    estimated_cost_inr: Math.round(cost * 100) / 100,
    cost_per_rescue_inr: s.rescued ? Math.round((cost / s.rescued) * 100) / 100 : null,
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

export async function shipmentList(service: Service, tenant: string, query: Record<string, string>) {
  const where = ['s.tenant=$1'];
  const params: unknown[] = [tenant];
  const add = (sql: string, value: unknown) => {
    params.push(value);
    where.push(sql.replace('?', `$${params.length}`));
  };
  for (const [name, column] of Object.entries(FILTERS)) if (query[name]) add(`${column} = ?`, query[name]);
  if (query.awb) add('s.awb ILIKE ?', `%${query.awb}%`);
  if (/^\d{4}-\d\d-\d\d$/.test(query.from ?? ''))
    add(`(s.attempted_at AT TIME ZONE 'Asia/Kolkata')::date >= ?::date`, query.from);
  if (/^\d{4}-\d\d-\d\d$/.test(query.to ?? ''))
    add(`(s.attempted_at AT TIME ZONE 'Asia/Kolkata')::date <= ?::date`, query.to);
  if (query.sla === 'breached') {
    where.push(`coalesce(c.first_contact_at, now()) > s.attempted_at + interval '30 minutes'`);
  }
  if (query.sla === 'due') {
    where.push(
      `c.first_contact_at IS NULL AND now() BETWEEN s.attempted_at + interval '15 minutes' AND s.attempted_at + interval '30 minutes'`,
    );
  }
  const page = Math.min(10_000, Math.max(1, Math.trunc(Number(query.page)) || 1));
  const rows = await service.db.query(
    `SELECT s.awb, s.brand, s.reason_code, s.recovery_status, s.attempted_at, s.customer_name,
       c.id AS conversation_id, c.status AS conversation_status, c.language, c.owner, c.first_contact_at, c.last_message_at,
       count(*) OVER()::int AS total
     FROM shipments s
     LEFT JOIN LATERAL (SELECT * FROM conversations c WHERE c.tenant=s.tenant AND c.awb=s.awb ORDER BY c.created_at DESC LIMIT 1) c ON true
     WHERE ${where.join(' AND ')}
     ORDER BY c.last_message_at DESC NULLS LAST, s.attempted_at DESC
     LIMIT 50 OFFSET ${(page - 1) * 50}`,
    params,
  );
  const total = rows[0]?.total ?? 0;
  const brands = await service.db.query('SELECT DISTINCT brand FROM shipments WHERE tenant=$1 ORDER BY brand', [
    tenant,
  ]);
  return {
    total,
    page,
    pages: Math.max(1, Math.ceil(total / 50)),
    brands: brands.map((b) => b.brand),
    rows: rows.map(({ total: _, customer_name, ...r }) => ({ ...r, customer: maskName(customer_name ?? '') })),
  };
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
    'SELECT key, type, status, attempts, updated_at FROM operations WHERE tenant=$1 AND awb=$2 ORDER BY created_at',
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
    messages: messages.map((m) => ({ ...m, text: redact(m.text) })),
    events,
    operations,
  };
}
