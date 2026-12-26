import type { NextFunction, Request, Response } from 'express';
import { createHash, timingSafeEqual } from 'node:crypto';
import { config } from '../config.ts';
import { sign } from '../lib/privacy.ts';

const digest = (value: string) => createHash('sha256').update(value).digest();
const matches = (given: string, expected: string) => timingSafeEqual(digest(given), digest(expected));

export const chatToken = (conversationId: string) => sign(`chat:${conversationId}`);
export const chatPath = (conversationId: string) =>
  `/chat.html?id=${conversationId}&t=${chatToken(conversationId)}`;
export const webhookPath = () => `/api/webhooks/tms/${sign('webhook')}`;

export function securityHeaders(req: Request, res: Response, next: NextFunction) {
  res.set({
    'content-security-policy': "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'strict-transport-security': 'max-age=31536000',
  });
  if (req.path.startsWith('/api/')) res.set('cache-control', 'no-store');
  next();
}

// Counts per IP address unless told to count by something else.
export function rateLimit(perMinute: number, keyOf = (req: Request) => req.ip ?? '') {
  const hits = new Map<string, number>();
  setInterval(() => hits.clear(), 60_000).unref();
  return (req: Request, res: Response, next: NextFunction) => {
    const key = keyOf(req);
    const count = (hits.get(key) ?? 0) + 1;
    hits.set(key, count);
    if (count > perMinute) {
      return void res.status(429).set('retry-after', '60').json({ error: 'too many requests' });
    }
    next();
  };
}

export function opsLogin(req: Request, res: Response, next: NextFunction) {
  const expected = 'Basic ' + Buffer.from(`${config.opsUser}:${config.opsPassword}`).toString('base64');
  if (matches(req.headers.authorization ?? '', expected)) return next();
  res.status(401).set('www-authenticate', 'Basic realm="Dellivery ops"').send('login required');
}

export function chatLink(req: Request, res: Response, next: NextFunction) {
  if (matches(String(req.query.t ?? ''), chatToken(String(req.params.id)))) return next();
  res.status(403).json({ error: 'invalid chat link' });
}

// A JSON body cannot be sent cross-site without a preflight, which blocks CSRF.
export function requireJson(req: Request, res: Response, next: NextFunction) {
  if (req.method === 'GET' || req.is('application/json')) return next();
  res.status(415).json({ error: 'send JSON' });
}

export function messageText(req: Request): string | null {
  const text = req.body?.text;
  if (typeof text !== 'string' || !text.trim() || text.length > 1000) return null;
  return text.trim();
}
