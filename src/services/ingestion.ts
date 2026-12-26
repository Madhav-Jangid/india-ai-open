// Bringing NDRs in from the TMS, by polling and by webhook.
import { config } from '../config.ts';
import { hash, log } from '../lib/privacy.ts';
import { createTmsClient, pageItems, pickNdr, TmsError, type Ndr, type TmsClient } from '../tms/client.ts';
import { NotFound, shipmentKey, type Context } from './context.ts';

export function createIngestion(
  ctx: Context,
  startConversation: (tenant: string, awb: string, onlyIfNew: boolean) => Promise<unknown>,
) {
  const { db } = ctx;

  // Safe to repeat: the same NDR arriving twice is stored once, and an older failed
  // attempt arriving late never replaces a newer one.
  async function store(tenant: string, ndr: Ndr): Promise<boolean> {
    const rows = await db.query(
      `INSERT INTO shipments (tenant, awb, ndr_id, brand, reason_code, courier_remark, attempt_no,
         attempted_at, payment_mode, cod_amount, customer_name, phone, preferred_language, address)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
       ON CONFLICT (tenant, awb) DO UPDATE SET ndr_id=$3, reason_code=$5, courier_remark=$6,
         attempt_no=$7, attempted_at=$8, address=$14, recovery_status='new'
       WHERE shipments.ndr_id <> $3 AND shipments.attempted_at < $8
       RETURNING awb`,
      [
        tenant,
        ndr.awb,
        ndr.ndr_id,
        ndr.brand ?? '',
        ndr.reason_code,
        ndr.courier_remark ?? '',
        ndr.attempt_no ?? 1,
        ndr.attempted_at ?? new Date(),
        ndr.payment_mode ?? 'COD',
        ndr.cod_amount ?? 0,
        ndr.customer?.name ?? '',
        ndr.customer?.phone ?? '',
        ndr.customer?.preferred_language ?? null,
        JSON.stringify(ndr.address ?? {}),
      ],
    );
    if (rows.length === 0) return false;
    await ctx.event(tenant, ndr.awb, 'ndr_received', 'tms', `${ndr.reason_code}, attempt ${ndr.attempt_no ?? 1}`);
    return true;
  }

  // A new NDR is asked for twice within seconds, by the webhook and by the chat that
  // starts. Both share one read, because the TMS allows only 30 requests a minute.
  const recent = new Map<string, Promise<unknown>>();
  function readNdr(tms: TmsClient, tenant: string, awb: string): Promise<unknown> {
    const key = shipmentKey(tenant, awb);
    const known = recent.get(key);
    if (known) return known;
    const reading = tms.getNdr(awb);
    const forget = () => recent.delete(key);
    recent.set(key, reading);
    reading.then((found) => (pickNdr(found, awb) ? setTimeout(forget, 5_000).unref() : forget()), forget);
    return reading;
  }

  // The NDR is read before the key is saved, so a bad key is never stored.
  async function ingestByAwb(apiKey: string, awb: string): Promise<string> {
    let response: unknown;
    try {
      response = await readNdr(createTmsClient(apiKey), hash(apiKey), awb);
    } catch (error) {
      if (await canUseStored(error, apiKey, awb)) return hash(apiKey);
      throw error;
    }
    const ndr = pickNdr(response, awb);
    if (!ndr) throw new NotFound('no NDR for this AWB');
    const tenant = await ctx.ensureTenant(apiKey);
    await store(tenant, ndr);
    return tenant;
  }

  // If the TMS is down, an NDR already stored for this same key can still be used.
  async function canUseStored(error: unknown, apiKey: string, awb: string): Promise<boolean> {
    const rejected = error instanceof TmsError && [400, 401, 403, 404].includes(error.status);
    if (rejected) return false;
    const stored = await db.query('SELECT 1 FROM shipments WHERE tenant=$1 AND awb=$2', [hash(apiKey), awb]);
    return stored.length > 0;
  }

  // Reads every page of open NDRs, then contacts a limited batch of those that have
  // no conversation yet. Later sweeps pick up the rest.
  async function sync(tenant: string) {
    const tms = await ctx.tmsFor(tenant);
    const stored = await db.query('SELECT ndr_id FROM shipments WHERE tenant=$1', [tenant]);
    const known = new Set(stored.map((row) => row.ndr_id));

    let page: number | null = 1;
    let seen = 0;
    let added = 0;
    const open: string[] = [];
    while (page) {
      const { items, nextPage }: ReturnType<typeof pageItems> = pageItems(await tms.listNdr('open', page));
      for (const ndr of items) {
        open.push(ndr.awb);
        if (known.has(ndr.ndr_id)) continue;
        // One bad record must not stop the rest.
        const isNew = await store(tenant, ndr).catch((error) => log('NDR skipped', error));
        if (isNew) added++;
      }
      seen += items.length;
      page = items.length ? nextPage : null;
    }

    const waiting = await db.query(
      `SELECT awb FROM shipments WHERE tenant=$1 AND recovery_status='new' AND awb = ANY($3)
       ORDER BY attempted_at DESC LIMIT $2`,
      [tenant, config.autoStartLimit, open],
    );
    for (const { awb } of waiting) {
      await startConversation(tenant, awb, true).catch((error) => log('chat not started', error));
    }
    return { seen, added, contacted: waiting.length };
  }

  async function handleWebhook(tenant: string, body: any) {
    const awb = body?.awb ?? body?.data?.awb ?? body?.ndr?.awb;
    if (typeof awb !== 'string') return;

    // The payload is only a hint. The record itself is read from the TMS.
    const ndr = pickNdr(await readNdr(await ctx.tmsFor(tenant), tenant, awb), awb);
    if (!ndr) return;
    await store(tenant, ndr);
    await startConversation(tenant, awb, true);
    log('webhook processed', { awb });
  }

  return { ingestByAwb, sync, handleWebhook };
}
