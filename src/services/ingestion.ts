// Bringing NDRs in from the TMS, by polling and by webhook.
import { config } from '../config.ts';
import { log } from '../lib/privacy.ts';
import { createTmsClient, pageItems, pickNdr, type Ndr } from '../tms/client.ts';
import { NotFound, type Context } from './context.ts';

export function createIngestion(
  ctx: Context,
  startConversation: (tenant: string, awb: string) => Promise<unknown>,
) {
  const { db } = ctx;

  // Safe to repeat: the same NDR arriving twice is stored once.
  async function store(tenant: string, ndr: Ndr): Promise<boolean> {
    const rows = await db.query(
      `INSERT INTO shipments (tenant, awb, ndr_id, brand, reason_code, courier_remark, attempt_no,
         attempted_at, payment_mode, cod_amount, customer_name, phone, preferred_language, address)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
       ON CONFLICT (tenant, awb) DO UPDATE SET ndr_id=$3, reason_code=$5, courier_remark=$6,
         attempt_no=$7, attempted_at=$8, address=$14, recovery_status='new'
       WHERE shipments.ndr_id <> $3
       RETURNING awb`,
      [
        tenant,
        ndr.awb,
        ndr.ndr_id,
        ndr.brand,
        ndr.reason_code,
        ndr.courier_remark ?? '',
        ndr.attempt_no ?? 1,
        ndr.attempted_at,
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

  // The NDR is read before the key is saved, so a bad key is never stored.
  async function ingestByAwb(apiKey: string, awb: string): Promise<string> {
    const response = await createTmsClient(apiKey).getNdr(awb);
    const ndr = pickNdr(response, awb);
    if (!ndr) throw new NotFound('no NDR for this AWB');
    const tenant = await ctx.ensureTenant(apiKey);
    await store(tenant, ndr);
    return tenant;
  }

  // Reads every page of open NDRs, then contacts a limited batch of shipments
  // that have no conversation yet. Later sweeps pick up the rest.
  async function sync(tenant: string) {
    const tms = await ctx.tmsFor(tenant);
    const stored = await db.query('SELECT ndr_id FROM shipments WHERE tenant=$1', [tenant]);
    const known = new Set(stored.map((row) => row.ndr_id));

    let page: number | null = 1;
    let seen = 0;
    let added = 0;
    while (page) {
      const { items, nextPage }: ReturnType<typeof pageItems> = pageItems(await tms.listNdr('open', page));
      for (const ndr of items) {
        if (!known.has(ndr.ndr_id) && (await store(tenant, ndr))) added++;
      }
      seen += items.length;
      page = items.length ? nextPage : null;
    }

    const waiting = await db.query(
      `SELECT awb FROM shipments WHERE tenant=$1 AND recovery_status='new'
       ORDER BY attempted_at DESC LIMIT $2`,
      [tenant, config.autoStartLimit],
    );
    for (const row of waiting) await startConversation(tenant, row.awb);
    return { seen, added, contacted: waiting.length };
  }

  async function handleWebhook(tenant: string, body: any) {
    const awb = body?.awb ?? body?.data?.awb ?? body?.ndr?.awb;
    if (typeof awb !== 'string') return;

    // The payload is only a hint. The record itself is read from the TMS.
    const ndr = pickNdr(await (await ctx.tmsFor(tenant)).getNdr(awb), awb);
    if (!ndr) return;
    await store(tenant, ndr);

    const [existing] = await db.query('SELECT 1 FROM conversations WHERE tenant=$1 AND awb=$2 LIMIT 1', [
      tenant,
      awb,
    ]);
    if (!existing) await startConversation(tenant, awb);
    log('webhook processed', { awb });
  }

  return { ingestByAwb, sync, handleWebhook };
}
