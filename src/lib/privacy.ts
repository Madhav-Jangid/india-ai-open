import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from 'node:crypto';
import { config } from '../config.ts';

// Hides phone numbers, pincodes, emails and keys. AWBs, dates and amounts stay readable.
export function redact(text: string): string {
  return latinDigits(text)
    .replace(/Bearer\s+\S+/gi, 'Bearer [KEY]')
    .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, '[EMAIL]')
    .replace(/(?<![\p{L}\d])(?!20\d\d-\d\d-\d\d)\+?\d(?:[\s().-]?\d){9,14}(?!\d)/gu, '[PHONE]')
    .replace(/(?<![\p{L}\d₹])(?:\d{3}\s?\d{3}|\d{5,7})(?!\d)/gu, '[PIN]');
}

// Devanagari and Tamil digits written as 0-9.
export const latinDigits = (text: string) =>
  text.replace(/[०-९௦-௯]/g, (digit) => String((digit.charCodeAt(0) - 0x966) % 0x80));

export function maskForLlm(text: string, customerName = ''): string {
  let out = redact(text).replace(/\d+[A-Za-z]?(?=\s*[,/])/g, '[NO]');
  for (const part of customerName.split(/\s+/).filter((p) => p.length > 2)) {
    out = out.replace(new RegExp(part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), '[NAME]');
  }
  return out;
}

export const maskPhone = (phone: string) => (phone ? `${phone.slice(0, 2)}XXXXXX${phone.slice(-2)}` : '');
export const maskName = (name: string) =>
  name
    .split(/\s+/)
    .map((p) => p.slice(0, 1) + '***')
    .join(' ');
export const maskAddress = (a: { city?: string; pincode?: string }) =>
  `[address hidden], ${a.city ?? ''} ${(a.pincode ?? '').slice(0, 3)}XXX`;

// Every log line goes through here so personal data is never printed.
export function log(message: string, extra?: unknown): void {
  const detail = extra === undefined ? '' : ' ' + (extra instanceof Error ? extra.message : JSON.stringify(extra));
  console.log(new Date().toISOString(), redact(message + detail));
}

const secretKey = createHash('sha256').update(config.appSecret).digest();

// TMS keys are stored encrypted (AES-256-GCM).
export function encrypt(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', secretKey, iv);
  const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), body].map((b) => b.toString('base64url')).join('.');
}

export function decrypt(sealed: string): string {
  const [iv, tag, body] = sealed.split('.').map((s) => Buffer.from(s, 'base64url'));
  const decipher = createDecipheriv('aes-256-gcm', secretKey, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8');
}

export const sign = (value: string) =>
  createHmac('sha256', config.appSecret).update(value).digest('base64url').slice(0, 24);
export const hash = (value: string) => createHash('sha256').update(value).digest('hex').slice(0, 16);
