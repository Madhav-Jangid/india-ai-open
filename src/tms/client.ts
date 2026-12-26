import { config } from '../config.ts';
import { log } from '../lib/privacy.ts';

export type Ndr = {
  ndr_id: string;
  awb: string;
  brand: string;
  reason_code: string;
  courier_remark?: string;
  attempt_no?: number;
  attempted_at: string;
  payment_mode?: string;
  cod_amount?: number;
  customer: { name: string; phone: string; preferred_language: string | null };
  address: { line1: string; city: string; pincode: string };
};

export class TmsError extends Error {
  status: number;
  // True when we cannot know whether the TMS applied the request.
  ambiguous: boolean;
  constructor(message: string, status: number, ambiguous: boolean) {
    super(message);
    this.status = status;
    this.ambiguous = ambiguous;
  }
}

// How far each kind of request may fill the minute. The last part is kept for customers
// waiting for an answer (writes, pincode checks), so new chats and polling cannot delay them.
const SHARE = { customer: 1, lookup: 0.75, poll: 0.5 };
// A lookup that has waited this long may use the whole limit, so it is never stuck.
const LOOKUP_PATIENCE_MS = 10_000;
export type Priority = keyof typeof SHARE;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Sliding one-minute window per API key.
export class RateLimiter {
  private sent: number[] = [];
  private pausedUntil = 0;
  private perMinute: number;
  constructor(perMinute: number) {
    this.perMinute = perMinute;
  }
  // Returns false when no slot would free up before the deadline.
  async acquire(priority: Priority, deadline = Infinity): Promise<boolean> {
    const patientUntil = priority === 'lookup' ? Date.now() + LOOKUP_PATIENCE_MS : Infinity;
    for (;;) {
      const now = Date.now();
      const share = now >= patientUntil ? 1 : SHARE[priority];
      const budget = Math.max(1, Math.floor(this.perMinute * share));
      this.sent = this.sent.filter((t) => now - t < 60_000);
      if (now >= this.pausedUntil && this.sent.length < budget) {
        this.sent.push(now);
        return true;
      }
      const free = this.sent.length >= budget ? this.sent[this.sent.length - budget] + 60_000 : now;
      const wait = Math.max(free, this.pausedUntil) - now + 5;
      if (now + wait > deadline) return false;
      await sleep(now < patientUntil ? Math.min(wait, patientUntil - now) : wait);
    }
  }
  pause(ms: number): void {
    this.pausedUntil = Math.max(this.pausedUntil, Date.now() + ms);
  }
}

const limiters = new Map<string, RateLimiter>();

export type WriteOptions = { attempts?: number; deadlineMs?: number };
type Options = WriteOptions & { priority?: Priority; body?: unknown; idempotencyKey?: string };

export function createTmsClient(apiKey: string, baseUrl = config.tms.baseUrl) {
  let limiter = limiters.get(apiKey);
  if (!limiter) limiters.set(apiKey, (limiter = new RateLimiter(config.tms.requestsPerMinute)));

  async function request<T = any>(method: 'GET' | 'POST', path: string, opts: Options = {}): Promise<T> {
    const attempts = opts.attempts ?? 5;
    const deadline = Date.now() + (opts.deadlineMs ?? Infinity);
    let ambiguous = false;
    let last = new TmsError('TMS request not sent', 0, false);

    for (let attempt = 1; attempt <= attempts && Date.now() < deadline; attempt++) {
      if (!(await limiter!.acquire(opts.priority ?? 'customer', deadline))) break;
      let res: Response;
      let body: any;
      let text = '';
      try {
        res = await fetch(baseUrl + path, {
          method,
          signal: AbortSignal.timeout(config.tms.timeoutMs),
          headers: {
            authorization: `Bearer ${apiKey}`,
            ...(opts.body === undefined ? {} : { 'content-type': 'application/json' }),
            ...(opts.idempotencyKey ? { 'idempotency-key': opts.idempotencyKey } : {}),
          },
          body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
        });
        text = await res.text();
        if (res.ok) body = text ? JSON.parse(text) : {};
      } catch (error) {
        // On a timeout, dropped connection or garbled reply the write may still have landed.
        ambiguous = true;
        last = new TmsError(`network error on ${method} ${path}: ${(error as Error).message}`, 0, true);
        await backoff(attempt, attempts);
        continue;
      }

      if (res.ok) return body as T;

      if (res.status === 429) {
        limiter!.pause(retryAfterMs(res.headers.get('retry-after')));
        last = new TmsError(`rate limited on ${path}`, 429, ambiguous);
        continue;
      }
      if (res.status >= 500) {
        ambiguous = true;
        last = new TmsError(`TMS ${res.status} on ${method} ${path}`, res.status, true);
        await backoff(attempt, attempts);
        continue;
      }
      // With a key, a write that had landed would be replayed as a success, so a
      // validation error means it never did.
      if (opts.idempotencyKey && [400, 422].includes(res.status)) ambiguous = false;
      throw new TmsError(`TMS ${res.status} on ${method} ${path}: ${text.slice(0, 200)}`, res.status, ambiguous);
    }
    log('TMS gave up', { method, path, status: last.status });
    throw last;
  }

  const seg = encodeURIComponent;
  return {
    request,
    listNdr: (status: 'open' | 'closed', page: number) =>
      request<any>('GET', `/v1/ndr?status=${status}&page=${page}&per_page=50`, { priority: 'poll' }),
    getNdr: (awb: string) => request<any>('GET', `/v1/ndr?awb=${seg(awb)}`, { priority: 'lookup' }),
    getPincode: (pin: string) => request<any>('GET', `/v1/pincodes/${seg(pin)}`),
    write: (awb: string, action: string, body: unknown, idempotencyKey: string, options: WriteOptions = {}) =>
      request<any>('POST', `/v1/shipments/${seg(awb)}/${action}`, { ...options, body, idempotencyKey }),
    registerWebhook: (url: string) => request('POST', '/v1/webhooks', { body: { url } }),
    createSandboxNdr: (body: unknown) => request<any>('POST', '/v1/sandbox/ndr', { body, attempts: 3 }),
  };
}

export type TmsClient = ReturnType<typeof createTmsClient>;

// Retry-After is a number of seconds or an HTTP date.
function retryAfterMs(header: string | null): number {
  const seconds = header === null ? 5 : Number(header);
  const ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(header!) - Date.now();
  return Number.isFinite(ms) ? Math.min(60_000, Math.max(0, ms)) : 5000;
}

async function backoff(attempt: number, attempts: number): Promise<void> {
  if (attempt >= attempts) return;
  await sleep(Math.random() * Math.min(5000, config.tms.retryBaseMs * 2 ** (attempt - 1)));
}

// The sandbox docs do not describe responses, so accept the common envelope shapes.
export function pickNdr(response: any, awb?: string): Ndr | null {
  const list: any[] = Array.isArray(response)
    ? response
    : (response?.data ??
      response?.items ??
      response?.results ??
      response?.events ??
      response?.ndrs ?? [response?.ndr ?? response]);
  const items = Array.isArray(list) ? list : [list];
  return (items.find((n) => n?.awb && (!awb || n.awb === awb)) as Ndr) ?? null;
}

export function pageItems(response: any): { items: Ndr[]; nextPage: number | null } {
  const items = Array.isArray(response)
    ? response
    : (response?.data ?? response?.items ?? response?.results ?? response?.events ?? response?.ndrs ?? []);
  const next = response?.next_page ?? response?.pagination?.next_page ?? null;
  return { items, nextPage: next === null ? null : Number(next) };
}

export async function isServiceable(tms: TmsClient, pin: string): Promise<boolean> {
  if (!/^[1-9]\d{5}$/.test(pin)) return false;
  try {
    const r = await tms.getPincode(pin);
    const flag = r?.serviceable ?? r?.data?.serviceable ?? r?.is_serviceable;
    return flag === undefined ? true : Boolean(flag);
  } catch (error) {
    if (error instanceof TmsError && [400, 404, 422].includes(error.status)) return false;
    throw error;
  }
}
