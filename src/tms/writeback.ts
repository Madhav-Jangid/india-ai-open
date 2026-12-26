import type { Db } from '../db/index.ts';
import { hash, log } from '../lib/privacy.ts';
import type { Action } from '../types.ts';
import { TmsError, type TmsClient, type WriteOptions } from './client.ts';

export type OpStatus = 'pending' | 'confirmed' | 'unknown' | 'failed' | 'superseded';

export type Operation = {
  key: string;
  tenant: string;
  awb: string;
  conversation_id: string;
  type: Action['type'];
  action: Action;
  status: OpStatus;
  attempts: number;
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
    case 'reattempt': {
      const note = action.by === 'desk' ? 'Booked by the NDR desk' : 'Confirmed by customer on chat';
      return ['reattempt', { date: action.date, slot: action.slot, note }];
    }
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
// jsonb does not keep key order, so sort before comparing. Who booked it does not matter.
const fingerprint = (a: Action) => JSON.stringify(Object.entries({ ...a, by: null }).sort());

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
  const stands = same && !['failed', 'superseded'].includes(same.status);
  if (stands && fingerprint(same.action) === fingerprint(action) && !(await overruled(db, same))) return same;

  await db.query(
    `UPDATE operations SET status='superseded', updated_at=now()
     WHERE tenant=$1 AND awb=$2 AND type = ANY($3) AND status IN ('pending','unknown')`,
    [tenant, awb, replacedBy(action.type)],
  );
  // The hash keeps a key tied to its content even if our database is ever reset.
  const content = hash(fingerprint(action)).slice(0, 8);
  const key = `ndr:${ndrId}:${action.type}:v${previous.length + 1}:${content}`;
  await db.query(
    `INSERT INTO operations (key, tenant, awb, conversation_id, type, action, status) VALUES ($1,$2,$3,$4,$5,$6,'pending')
     ON CONFLICT (tenant, key) DO NOTHING`,
    [key, tenant, awb, conversationId, action.type, JSON.stringify(action)],
  );
  await recordEvent(db, tenant, awb, 'write_attempted', 'system', `${describe(action)} (${key})`);
  return {
    key,
    tenant,
    awb,
    conversation_id: conversationId,
    type: action.type,
    action,
    status: 'pending',
    attempts: 0,
  };
}

// True when a later return cancelled this decision, or this return was cancelled by a
// later decision. The same choice made again after that has to be sent again.
async function overruled(db: Db, op: Operation): Promise<boolean> {
  const later = await db.query(
    `SELECT 1 FROM operations
     WHERE tenant=$1 AND awb=$2 AND type <> $3 AND type <> 'opt_out' AND ($3 = 'rto' OR type = 'rto')
       AND status NOT IN ('failed','superseded')
       AND created_at > (SELECT created_at FROM operations WHERE tenant=$1 AND key=$4) LIMIT 1`,
    [op.tenant, op.awb, op.type, op.key],
  );
  return later.length > 0;
}

export async function send(db: Db, tms: TmsClient, op: Operation, options: WriteOptions = {}): Promise<OpStatus> {
  if (op.status === 'confirmed') return 'confirmed';
  const [path, body] = toRequest(op.action);
  let status: OpStatus = 'confirmed';
  let error = '';
  try {
    await tms.write(op.awb, path, body, op.key, options);
  } catch (e) {
    status = outcomeOf(e, op);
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

function outcomeOf(error: unknown, op: Operation): OpStatus {
  if (!(error instanceof TmsError)) return 'unknown';
  // The TMS answers 409 when the customer has already opted out, which is what we wanted.
  if (op.type === 'opt_out' && error.status === 409) return 'confirmed';
  const rejected = error.status >= 400 && error.status < 500 && error.status !== 429;
  return rejected && !error.ambiguous ? 'failed' : 'unknown';
}
