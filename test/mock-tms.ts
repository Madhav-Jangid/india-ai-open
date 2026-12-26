// An in-memory stand-in for the sandbox, built from its published routes. It can
// apply a write and then "lose" the response, which is the case the graders test.
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Ndr } from '../src/tms/client.ts';

export type Write = { awb: string; action: string; body: any; key: string };

export async function startMockTms() {
  const ndrs = new Map<string, Ndr>();
  const writes: Write[] = [];
  const replies = new Map<string, unknown>();
  const optedOut = new Set<string>();
  const faults = { loseResponses: 0, failRequests: 0, rateLimit: 0, garble: 0, reject: 0 };
  let requests = 0;

  const read = async (req: IncomingMessage) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    return body ? JSON.parse(body) : {};
  };

  function add(n: Partial<Ndr> & { awb: string }) {
    const index = ndrs.size;
    ndrs.set(n.awb, {
      ndr_id: `NDR-${n.awb}`,
      brand: 'Plum',
      reason_code: 'CUSTOMER_NOT_REACHABLE',
      attempt_no: 1,
      attempted_at: new Date().toISOString(),
      payment_mode: 'COD',
      cod_amount: 499,
      customer: { name: 'Asha Verma', phone: `98${String(10000000 + index)}`, preferred_language: null },
      address: { line1: '12, MG Road', city: 'Pune', pincode: '411001' },
      ...n,
    });
    return n.awb;
  }

  const server = createServer(async (req, res) => {
    requests++;
    const url = new URL(req.url!, 'http://mock');
    const send = (status: number, body: unknown, headers: Record<string, string> = {}) =>
      res.writeHead(status, { 'content-type': 'application/json', ...headers }).end(JSON.stringify(body));
    const body = await read(req);
    if (!req.headers.authorization) return send(401, { error: 'no key' });
    if (faults.rateLimit > 0) {
      faults.rateLimit--;
      return send(429, {}, { 'retry-after': '0' });
    }
    if (faults.failRequests > 0) {
      faults.failRequests--;
      return send(500, { error: 'boom' });
    }

    if (url.pathname === '/v1/ndr') {
      const awb = url.searchParams.get('awb');
      if (awb) return ndrs.has(awb) ? send(200, { data: [ndrs.get(awb)] }) : send(404, {});
      const page = Number(url.searchParams.get('page') ?? 1);
      const per = Number(url.searchParams.get('per_page') ?? 50);
      const all = [...ndrs.values()];
      return send(200, {
        data: all.slice((page - 1) * per, page * per),
        next_page: page * per < all.length ? page + 1 : null,
      });
    }
    if (url.pathname === '/v1/sandbox/ndr') {
      // Like the real sandbox, every test NDR carries the same phone number.
      const id = String(ndrs.size).padStart(8, '0');
      const awb = `DLVS${id}`;
      const customer = {
        name: body.customer_name ?? 'Kavya Sharma',
        phone: '9167021521',
        preferred_language: body.language ?? null,
      };
      add({ awb, ndr_id: `NDRS${id}`, reason_code: body.reason_code, customer });
      return send(201, ndrs.get(awb));
    }
    const pin = url.pathname.match(/^\/v1\/pincodes\/(.+)$/);
    if (pin) {
      const valid = /^[1-9]\d{5}$/.test(pin[1]);
      return send(200, { pincode: pin[1], valid, serviceable: valid && !pin[1].startsWith('9') });
    }

    const match = url.pathname.match(/^\/v1\/shipments\/([^/]+)\/([a-z-]+)$/);
    if (match && req.method === 'POST') {
      const [, awb, action] = match;
      const key = String(req.headers['idempotency-key'] ?? '');
      if (faults.reject > 0) {
        faults.reject--;
        return send(422, { error: { code: 'BAD_DATE' } });
      }
      // A repeated key replays the first answer. After an opt-out every new write is refused.
      if (!key || !replies.has(key)) {
        if (optedOut.has(awb)) return send(409, { error: { code: 'OPTED_OUT' } });
        writes.push({ awb, action, body, key });
        if (action === 'opt-out') optedOut.add(awb);
        replies.set(key, {
          awb,
          status: { reattempt: 'REATTEMPT_SCHEDULED', rto: 'RTO_CONFIRMED' }[action] ?? 'NDR',
          next_attempt: action === 'reattempt' ? { date: body.date, slot: body.slot } : null,
          payment_mode: action === 'payment-mode' ? 'PREPAID_PENDING' : 'COD',
          opted_out: optedOut.has(awb),
        });
      }
      if (faults.loseResponses > 0) {
        faults.loseResponses--;
        return send(500, { error: 'response lost after write' });
      }
      if (faults.garble > 0) {
        faults.garble--;
        return void res.writeHead(200).end('<html>gateway</html>');
      }
      return send(200, replies.get(key));
    }
    send(404, {});
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    ndrs,
    writes,
    faults,
    requests: () => requests,
    add,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
