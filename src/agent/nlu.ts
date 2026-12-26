// Rule-based reading of customer messages: language, intent, day and time slot.
// The word lists live in phrases.ts. No model is involved here.
import { addDays, todayIst, weekday } from '../lib/dates.ts';
import type { Intent, Language, Slot, Understanding } from '../types.ts';
import { looksLikeAddress } from './address.ts';
import * as say from './phrases.ts';

const HINGLISH =
  /\b(hai|hain|nahi|nahin|kya|haan|haanji|hanji|karo|kar|kardo|kal|parso|subah|shaam|sham|dopahar|raat|mein|ghar|bhai|bhaiyy?a|maine|phir|lunga|dunga|karunga|galat|paas|chahiye|theek|thik|sahi|accha|bhej|jao|kyun|baar|aaj|kaun|jeeta|tha|thi|hoon|mat|toh|abhi|pe|ko|ke|ki|bhi|yeh|kuch|gaya|gayi|aap|aapka|aapki|tum|mera|meri|mere|mujhe|liye|kab|kahan|kidhar|kitna|kitne|aayega|milega|batao|dedo|wapas|paise|rupaye|saale|shukriya|dhanyavaad|kamin[ae]|bhosd\w*|madarchod|bakwas|bekaar)\b/i;
const TAMIL_IN_LATIN = /\b(naalai\w*|kaalai|maalai|vaanga|venum|vendam|venaam|illai|aamaa?|panam)\b/i;
const ENGLISH =
  /\b(the|is|please|i|can|send|yes|what|you|deliver|tomorrow|address|pay|my|it|not|today|correct|no|give|order)\b/i;

// Returns null when a message says nothing about language, such as "STOP" or "560038".
export function detectLanguage(text: string): Language | null {
  if (/[\u0B80-\u0BFF]/.test(text)) return 'ta';
  if (/[\u0900-\u097F]/.test(text)) return 'hi';
  if (/^\s*(stop|ok|okay|yes|no|thanks|thank you)\s*[.!]*\s*$/i.test(text)) return null;
  if (TAMIL_IN_LATIN.test(text)) return 'ta';
  if (HINGLISH.test(text)) return 'hinglish';
  // "Flat no 14" is an address label, not an English sentence.
  return ENGLISH.test(text.replace(/\b(flat|house|h|plot|door|shop|room)\.?\s*no\b/gi, ' ')) ? 'en' : null;
}

const straightQuotes = (text: string) => text.replace(/[’‘]/g, "'").replace(/[“”]/g, '"');

export function isOptOut(text: string): boolean {
  const plain = straightQuotes(text);
  return say.OPT_OUT.some((pattern) => pattern.test(plain));
}

export const isNegated = (text: string) => say.NEGATION.test(straightQuotes(text).replace(say.HARMLESS_NO, ' '));

// A yes we can act on: it opens with agreement and takes nothing back.
export const isAgreement = (text: string) => say.YES.test(straightQuotes(text)) && !isNegated(text);

// "Yes, cancel it" or the bare refusal said again, but not "why would I cancel?".
export function confirmsRefusal(text: string): boolean {
  const plain = straightQuotes(text);
  return !/\?\s*$/.test(plain) && (say.YES.test(plain) || say.BARE_REFUSAL.test(plain));
}

// Simple questions the agent can answer from the shipment itself.
export function questionIn(text: string): 'amount' | 'where' | 'who' | null {
  if (say.ASKS_AMOUNT.test(text)) return 'amount';
  if (say.ASKS_WHERE.test(text)) return 'where';
  return say.ASKS_WHO.test(text) ? 'who' : null;
}

// "I don't want to cancel", "cancel mat karo".
export const keepsParcel = (text: string) => straightQuotes(text).search(say.NOT_A_REFUSAL) >= 0;

const clauses = (text: string) =>
  text
    .replace(say.NOT_A_REFUSAL, ' ')
    .split(say.CLAUSE_BREAK)
    .filter((clause) => clause.trim());

// In "Good morning, not tomorrow, Friday evening" only the last part is the request.
// Clauses that rule something out are skipped. One that names both a day and a time
// wins, then the last that names either. If nothing is left the whole text is read.
function pick<T>(text: string, today: string, read: (clause: string) => T | null): T | null {
  const usable = clauses(text).filter((clause) => !say.RULED_OUT.test(clause));
  const complete = usable.findLast((clause) => readDate(clause, today) && readSlot(clause));
  if (complete) return read(complete);
  const last = usable.map(read).findLast((value) => value !== null);
  if (last !== undefined) return last;
  // "Can't do tomorrow morning, evening is ok" still means tomorrow. A message whose
  // usable parts name no day or time at all is not about the slot.
  if (usable.length && !usable.some((clause) => readDate(clause, today) || readSlot(clause))) return null;
  return read(text.replace(say.NOT_A_REFUSAL, ' ')) ?? read(text);
}

export const parseSlot = (text: string, today = todayIst()) => pick(text, today, readSlot);
// Returns the date the customer named, even if it is not allowed. It is validated later.
export const parseDate = (text: string, today = todayIst()) =>
  pick(text, today, (clause) => readDate(clause, today));

const CLOCK_TIMES = [
  /\b(\d{1,2})(?::\d{2})?\s*(am|pm|baje|बजे|மணி|o'?clock)(?![A-Za-z])/i, // 5 pm, 8 baje
  /\b(\d{1,2}):\d{2}\b/, // 17:00
  /\b(?:between|from|after|around|by|before|at)\s+(\d{1,2})\b(?!\s*(?:days?|din|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec))/i,
  /\b(\d{1,2})\s*(?:se|-|to)\s*\d{1,2}\b/i, // 5 se 7
  /\b(\d{1,2})\s*(?:ke baad|के बाद)/i,
];
const SPOKEN_HOUR = /\b(ek|do|teen|char|paanch|panch|che) baje\b|(एक|दो|तीन|चार|पाँच|पांच|छह) बजे/i;

function readSlot(text: string): Slot | null {
  for (const [slot, pattern] of say.SLOT_WORDS) if (pattern.test(text)) return slot;
  const spoken = text.match(SPOKEN_HOUR);
  if (spoken) return /^(char|paa?nch|che|चार|पा|छ)/i.test(spoken[0]) ? 'evening' : 'afternoon';

  const time = CLOCK_TIMES.map((pattern) => text.match(pattern)).find(Boolean);
  if (!time || Number(time[1]) > 23) return null;
  let hour = Number(time[1]);
  if (hour <= 12) {
    // Without am or pm, 1 to 7 means after noon: couriers do not come at 5 in the morning.
    const suffix = time[2]?.toLowerCase();
    hour %= 12;
    if (suffix === 'pm' || (suffix !== 'am' && hour < 8)) hour += 12;
  }
  return hour < 12 ? 'morning' : hour < 16 ? 'afternoon' : 'evening';
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MONTH = MONTHS.join('|');
const NUMBERS: Record<string, number> = {
  ...{ one: 1, two: 2, three: 3, ek: 1, do: 2, teen: 3 },
  ...{ एक: 1, दो: 2, तीन: 3, இரண்டு: 2, மூன்று: 3 },
};
const IN_DAYS = [
  /\b(?:in|after)\s+(\d{1,2}|one|two|three)\s+days?\b/i,
  /\b(\d{1,2}|two|three)\s+days?\s+later\b/i,
  /(?<![\p{L}\p{N}])(\d{1,2}|ek|do|teen|एक|दो|तीन)\s*(?:din|दिन)\s*(?:ke |के )?(?:baad|mein|बाद|में)/iu,
  /(\d{1,2}|இரண்டு|மூன்று)\s*நாள்/i,
];

function readDate(text: string, today: string): string | null {
  const iso = text.match(/\b(20\d\d-\d\d-\d\d)\b/);
  if (iso) return iso[1];
  // "day after tomorrow" has to be tested before "tomorrow".
  if (say.DAY_AFTER_TOMORROW.test(text)) return addDays(today, 2);
  if (say.TOMORROW.test(text)) return addDays(today, 1);
  if (say.TODAY.test(text)) return today;

  const inDays = IN_DAYS.map((pattern) => text.match(pattern)).find(Boolean);
  if (inDays) return addDays(today, NUMBERS[inDays[1].toLowerCase()] ?? Number(inDays[1]));
  if (say.NEXT_WEEK.test(text)) return addDays(today, 7);
  const day = say.WEEKDAYS.findIndex((pattern) => pattern.test(text));
  if (day >= 0) return addDays(today, (day - weekday(today) + 7) % 7);
  return readCalendarDate(text, today);
}

// "28 Dec", "Dec 28", "28/12", or just "28th" and "28 ko".
function readCalendarDate(text: string, today: string): string | null {
  const [thisYear, thisMonth, thisDay] = today.split('-').map(Number);
  const dayFirst = text.match(new RegExp(String.raw`\b(\d{1,2})(?:st|nd|rd|th)?\s*(${MONTH})`, 'i'));
  const monthFirst = text.match(new RegExp(String.raw`\b(${MONTH})[a-z]*\.?\s+(\d{1,2})\b`, 'i'));
  const slashed = text.match(/\b(\d{1,2})\/(1[0-2]|0?[1-9])\b/);
  const dayOnly = text.match(/\b(\d{1,2})(?:st|nd|rd|th|\s*(?:tarikh|tareekh|तारीख|தேதி)|\s+ko\b)/i);
  const monthNumber = (name: string) => MONTHS.indexOf(name.toLowerCase()) + 1;

  let date: number, month: number;
  if (dayFirst) [date, month] = [Number(dayFirst[1]), monthNumber(dayFirst[2])];
  else if (monthFirst) [date, month] = [Number(monthFirst[2]), monthNumber(monthFirst[1])];
  else if (slashed) [date, month] = [Number(slashed[1]), Number(slashed[2])];
  else if (dayOnly) {
    date = Number(dayOnly[1]);
    month = date >= thisDay ? thisMonth : (thisMonth % 12) + 1;
  } else return null;

  if (date < 1 || date > 31) return null;
  const year = month < thisMonth ? thisYear + 1 : thisYear;
  return `${year}-${String(month).padStart(2, '0')}-${String(date).padStart(2, '0')}`;
}

// Order matters: safety first, then money, then delivery, then a plain yes or no.
export function understand(raw: string, today = todayIst()): Understanding {
  const text = straightQuotes(raw);
  const date = parseDate(text, today);
  const slot = parseSlot(text, today);
  const result = (intent: Intent): Understanding => ({ intent, date, slot });
  const asksForSlot = (from: string, ...unless: RegExp[]) =>
    clauses(from).some(
      (clause) =>
        ![say.RULED_OUT, ...unless].some((pattern) => pattern.test(clause)) &&
        Boolean(readDate(clause, today) && readSlot(clause)),
    );

  if (isOptOut(text)) return result('opt_out');
  // A complete address comes before small talk: "near the coupon shop, 411001".
  if (/(?<!\d)\d{6}(?!\d)/.test(text) && text.split(',').length >= 3) return result('address');

  // "This bloody phone was off, come tomorrow evening" is a request, not abuse.
  const request = asksForSlot(text, say.ABUSE, say.STRONG_ABUSE, say.OFF_TOPIC);
  if (say.STRONG_ABUSE.test(text) || (say.ABUSE.test(text) && !request)) return result('abuse');
  if (say.DISCOUNT.test(text.replace(say.NO_DISCOUNT_NEEDED, ' '))) return result('discount');
  if (say.OFF_TOPIC.test(text) && !request) return result('off_topic');

  const wanted = text.replace(say.NOT_A_REFUSAL, ' ').replace(say.NOT_PREPAID, ' ');
  if (say.REFUSAL.test(wanted) && !asksForSlot(wanted, say.REFUSAL)) return result('refusal');
  if (say.PREPAID.test(wanted)) return result('prepaid');
  // "Kal shaam ko aana, gali ke bahar call karna" mentions a street but is about a slot.
  if (looksLikeAddress(text) && !(date && slot && !/\d{6}/.test(text))) return result('address');
  if (date || slot) return result('reattempt');

  const answer = text.replace(say.HARMLESS_NO, ' ');
  if (say.NO.test(answer) || say.YES_THEN_NO.test(answer)) return result('no');
  // A yes with a "not" further along is unclear, so the question is asked again.
  if (isAgreement(text)) return result('yes');
  return result('unknown');
}
