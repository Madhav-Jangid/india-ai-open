// Shared data access used by every service.
import type { Db } from '../db/index.ts';
import { clock } from '../lib/dates.ts';
import { decrypt, encrypt, hash } from '../lib/privacy.ts';
import { createTmsClient } from '../tms/client.ts';
import { recordEvent } from '../tms/writeback.ts';
import { ALL_ACTIONS, ALL_LANGUAGES, type AgentState, type Language } from '../types.ts';

export class NotFound extends Error {}
export class Conflict extends Error {}

export type Conversation = {
  id: string;
  tenant: string;
  awb: string;
  state: AgentState;
  status: string;
  language: Language;
  owner: 'ai' | 'human';
  reminder_sent_at: Date | null;
  last_message_at: Date | null;
};

export type Shipment = {
  tenant: string;
  awb: string;
  ndr_id: string;
  brand: string;
  reason_code: string;
  courier_remark: string;
  attempt_no: number;
  attempted_at: Date;
  payment_mode: string;
  cod_amount: string;
  customer_name: string;
  phone: string;
  preferred_language: Language | null;
  address: { city?: string; pincode?: string };
  recovery_status: string;
};

// NDRs made with POST /v1/sandbox/ndr all carry the same phone number, so there a
// STOP would silence every other test customer. Their opt-out covers one shipment.
export const isSandbox = (shipment: Shipment) => /^NDRS[0-9A-F]{8}$/.test(shipment.ndr_id);
export const contactOf = (shipment: Shipment) => (isSandbox(shipment) ? shipment.awb : shipment.phone);

export type Context = ReturnType<typeof createContext>;

export function createContext(db: Db) {
  // One queue per conversation so two messages, or a message and a takeover,
  // never run at the same time. This relies on the app being a single process.
  const locks = new Map<string, Promise<unknown>>();

  function withLock<T>(key: string, job: () => Promise<T>): Promise<T> {
    const run = (locks.get(key) ?? Promise.resolve()).then(job, job);
    const tail = run.catch(() => {});
    locks.set(key, tail);
    void tail.then(() => locks.get(key) === tail && locks.delete(key));
    return run;
  }

  async function ensureTenant(apiKey: string): Promise<string> {
    const id = hash(apiKey);
    await db.query('INSERT INTO tenants (id, key_enc) VALUES ($1,$2) ON CONFLICT (id) DO UPDATE SET key_enc=$2', [
      id,
      encrypt(apiKey),
    ]);
    return id;
  }

  async function tmsFor(tenant: string) {
    const [row] = await db.query('SELECT key_enc FROM tenants WHERE id=$1', [tenant]);
    if (!row) throw new NotFound('unknown tenant');
    return createTmsClient(decrypt(row.key_enc));
  }

  async function brandPolicy(name: string) {
    const [row] = await db.query('SELECT * FROM brands WHERE name=$1', [name]);
    return {
      tone: (row?.tone ?? 'friendly') as string,
      allowedActions: (row?.allowed_actions ?? ALL_ACTIONS) as string[],
      languages: (row?.languages ?? ALL_LANGUAGES) as Language[],
      reminderEnabled: (row?.reminder_enabled ?? true) as boolean,
    };
  }

  async function shipment(tenant: string, awb: string): Promise<Shipment> {
    const [row] = await db.query<Shipment>('SELECT * FROM shipments WHERE tenant=$1 AND awb=$2', [tenant, awb]);
    if (!row) throw new NotFound('unknown shipment');
    return row;
  }

  async function conversation(id: string): Promise<Conversation> {
    const [row] = await db.query<Conversation>('SELECT * FROM conversations WHERE id=$1', [id]);
    if (!row) throw new NotFound('unknown conversation');
    return row;
  }

  async function isOptedOut(tenant: string, shipment: Shipment): Promise<boolean> {
    const rows = await db.query('SELECT 1 FROM opt_outs WHERE tenant=$1 AND phone_hash=$2', [
      tenant,
      hash(contactOf(shipment)),
    ]);
    return rows.length > 0;
  }

  async function setRecovery(tenant: string, awb: string, status: string) {
    await db.query('UPDATE shipments SET recovery_status=$3 WHERE tenant=$1 AND awb=$2', [tenant, awb, status]);
  }

  async function addMessage(conversationId: string, sender: 'agent' | 'customer' | 'human', text: string) {
    await db.query('INSERT INTO messages (conversation_id, sender, text) VALUES ($1,$2,$3)', [
      conversationId,
      sender,
      text,
    ]);
    await db.query('UPDATE conversations SET last_message_at=$2 WHERE id=$1', [conversationId, clock.now()]);
  }

  async function saveState(id: string, state: AgentState) {
    const finished = ['resolved', 'opted_out', 'closed'].includes(state.status);
    await db.query(
      `UPDATE conversations SET state=$2, status=$3, language=$4,
         resolved_at = CASE WHEN $5 THEN COALESCE(resolved_at, $6) ELSE NULL END
       WHERE id=$1`,
      [id, JSON.stringify(state), state.status, state.language, finished, clock.now()],
    );
  }

  const event = (tenant: string, awb: string, type: string, actor: string, detail = '') =>
    recordEvent(db, tenant, awb, type, actor, detail);

  return {
    db,
    withLock,
    ensureTenant,
    tmsFor,
    brandPolicy,
    shipment,
    conversation,
    isOptedOut,
    setRecovery,
    addMessage,
    saveState,
    event,
  };
}
