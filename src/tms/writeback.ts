import type { Db } from '../db/index.ts';
import { log } from '../lib/privacy.ts';
import type { Action } from '../types.ts';
import { TmsError, type TmsClient } from './client.ts';

export type OpStatus = 'pending' | 'confirmed' | 'unknown' | 'failed' | 'superseded';

export type Operation = {
  key: string;
  tenant: string;
  awb: string;
  conversation_id: string;
  type: Action['type'];
  action: Action;
  status: OpStatus;
};

export async function recordEvent(db: Db, tenant: string, awb: string, type: string, actor: string, detail = '') {
  await db.query('INSERT INTO events (tenant, awb, type, actor, detail) VALUES ($1,$2,$3,$4,$5)', [
    tenant,
    awb,
    type,
    actor,
    detail,
  ]);
}

export function toRequest(action: Action): [path: string, body: unknown] {
  switch (action.type) {
    case 'reattempt':
      return ['reattempt', { date: action.date, slot: action.slot, note: 'Confirmed by customer on chat' }];
    case 'address_update':
      return [
        'address',
        { line1: action.line1, landmark: action.landmark, city: action.city, pincode: action.pincode },
      ];
    case 'prepaid':
      return ['payment-mode', { mode: 'prepaid' }];
    case 'rto':
      return ['rto', { reason: action.reason }];
    case 'opt_out':
      return ['opt-out', {}];
  }
}

const describe = (a: Action) => (a.type === 'reattempt' ? `${a.type} ${a.date} ${a.slot}` : a.type);
// jsonb does not keep key order, so sort before comparing.
const fingerprint = (a: Action) => JSON.stringify(Object.entries(a).sort());

// Unfinished writes that a new decision makes wrong. A return and a delivery rule
// each other out, while a new address and a new slot can both stand.
function replacedBy(type: Action['type']): Action['type'][] {
  if (type === 'opt_out') return ['opt_out'];
  return type === 'rto' ? ['rto', 'reattempt', 'address_update', 'prepaid'] : [type, 'rto'];
}

// One idempotency key per decision, stored before the request is sent. Repeating
// a decision returns the same key. Changing it creates the next version and
// retires unfinished ones, so a late retry cannot undo the newer choice.
export async function prepare(
  db: Db,
  tenant: string,
  awb: string,
  ndrId: string,
  conversationId: string,
  action: Action,
): Promise<Operation> {
  const previous = await db.query<Operation>(
    'SELECT * FROM operations WHERE tenant=$1 AND awb=$2 AND type=$3 ORDER BY created_at DESC, key DESC',
    [tenant, awb, action.type],
  );
  const same = previous.find((p) => p.key.startsWith(`ndr:${ndrId}:`));
  if (
    same &&
    same.status !== 'failed' &&
    same.status !== 'superseded' &&
    fingerprint(same.action) === fingerprint(action)
  )
    return same;

  await db.query(
    `UPDATE operations SET status='superseded', updated_at=now()
     WHERE tenant=$1 AND awb=$2 AND type = ANY($3) AND status IN ('pending','unknown')`,
    [tenant, awb, replacedBy(action.type)],
  );
  const key = `ndr:${ndrId}:${action.type}:v${previous.length + 1}`;
  await db.query(
    `INSERT INTO operations (key, tenant, awb, conversation_id, type, action, status) VALUES ($1,$2,$3,$4,$5,$6,'pending')
     ON CONFLICT (tenant, key) DO NOTHING`,
    [key, tenant, awb, conversationId, action.type, JSON.stringify(action)],
  );
  await recordEvent(db, tenant, awb, 'write_attempted', 'system', `${describe(action)} (${key})`);
  return { key, tenant, awb, conversation_id: conversationId, type: action.type, action, status: 'pending' };
}

export async function send(db: Db, tms: TmsClient, op: Operation): Promise<OpStatus> {
  if (op.status === 'confirmed') return 'confirmed';
  const [path, body] = toRequest(op.action);
  let status: OpStatus = 'confirmed';
  let error = '';
  try {
    await tms.write(op.awb, path, body, op.key);
  } catch (e) {
    status =
      e instanceof TmsError && !e.ambiguous && e.status >= 400 && e.status < 500 && e.status !== 429
        ? 'failed'
        : 'unknown';
    error = (e as Error).message.slice(0, 300);
    log('TMS write not confirmed', { key: op.key, status });
  }
  await db.query(
    'UPDATE operations SET status=$3, error=$4, attempts=attempts+1, updated_at=now() WHERE tenant=$1 AND key=$2',
    [op.tenant, op.key, status, error],
  );
  if (status !== op.status)
    await recordEvent(db, op.tenant, op.awb, `write_${status}`, 'system', `${describe(op.action)} (${op.key})`);
  return status;
}
