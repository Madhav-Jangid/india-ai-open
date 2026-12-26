// Rule-based reading of customer messages: language, intent, day and time slot.
// The word lists live in phrases.ts. No model is involved here.
import { addDays, todayIst, weekday } from '../lib/dates.ts';
import { latinDigits } from '../lib/privacy.ts';
import type { Intent, Language, Slot, Understanding } from '../types.ts';
import { looksLikeAddress } from './address.ts';
import * as say from './phrases.ts';

const HINGLISH =
  /\b(hai|hain|nahi|nahin|kya|haan|haanji|hanji|karo|kar|kardo|kal|parso|subah|shaam|sham|dopahar|raat|mein|ghar|bhai|bhaiyy?a|maine|phir|lunga|dunga|karunga|galat|paas|chahiye|theek|thik|sahi|accha|bhej|jao|kyun|baar|aaj|kaun|jeeta|tha|thi|hoon|mat|toh|abhi|pe|ko|ke|ki|bhi|yeh|kuch|gaya|gayi|aap|aapka|aapki|tum|mera|meri|mere|mujhe|liye|kab|kahan|kidhar|kitna|kitne|aayega|milega|batao|dedo|wapas|paise|rupaye|saale|shukriya|dhanyavaad|kamin[ae]|bhosd\w*|madarchod|bakwas|bekaar|rehta|rehti|hu|hun|karna|dena|lena)\b/i;
const TAMIL_IN_LATIN =
  /\b(naa?lai\w*|kaalai\w*|maalai\w*|ma[dt]hiyam|velli|\w*kizhamai|vaanga|venum|vendaa?m|venaa?m|illai|aa?maa*(?:m|nga)|aamaa?|seri|sari|panam|pa(?:nn?u|nr|ndr)\w*|anup+\w*|neenga|entha|yaa?ru|pakkathu?\w*)\b/i;
const ENGLISH =
  /\b(the|is|please|i|can|send|yes|what|you|deliver|tomorrow|address|pay|my|it|not|today|correct|no|give|order)\b/i;

// Returns null when a message says nothing about language, such as "STOP" or "560038".
export function detectLanguage(raw: string): Language | null {
  if (/[\u0B80-\u0BFF]/.test(raw)) return 'ta';
  if (/[\u0900-\u097F]/.test(raw)) return 'hi';
  const text = tidy(raw);
  if (/^\s*(stop|ok|okay|yes|no|thanks|thank you)\s*[.!]*\s*$/i.test(text)) return null;
  if (TAMIL_IN_LATIN.test(text)) return 'ta';
  if (HINGLISH.test(text)) return 'hinglish';
  // "Flat no 14" is an address label, not an English sentence.
  return ENGLISH.test(text.replace(/\b(flat|house|h|plot|door|shop|room)\.?\s*no\b/gi, ' ')) ? 'en' : null;
}

// Plain quotes, plain digits and one spelling per word, so each phrase is listed once.
function tidy(raw: string): string {
  const text = latinDigits(raw).replace(/[’‘]/g, "'").replace(/[“”]/g, '"');
  return say.SPELLING.reduce((result, [variants, word]) => result.replace(variants, word), text);
}

export function isOptOut(text: string): boolean {
  const plain = tidy(text);
  return say.OPT_OUT.some((pattern) => pattern.test(plain));
}

export const isNegated = (text: string) => say.NEGATION.test(tidy(text).replace(say.HARMLESS_NO, ' '));

// "Yes but let me ask my wife", "ok if it is free" and "haan?" are not answers yet.
export function hasDoubt(text: string): boolean {
  const plain = tidy(text).replace(say.HARMLESS_NO, ' ').replace(say.VISIT_NOTE, ' ');
  const afterYes = plain.replace(say.YES, '');
  return plain.includes('?') || say.DOUBT.test(plain) || say.BUT_AFTER_YES.test(afterYes) || offersDays(plain);
}

// A yes we can act on: it opens with agreement, takes nothing back and has no conditions.
export const isAgreement = (text: string) => say.YES.test(tidy(text)) && !isNegated(text) && !hasDoubt(text);

// "Yes, cancel it" or the bare refusal said again, but not "yes, I want it".
export function confirmsRefusal(text: string): boolean {
  const plain = tidy(text);
  return (say.YES.test(plain) || say.BARE_REFUSAL.test(plain)) && !hasDoubt(text) && !wantsParcel(text);
}

// Asks for the parcel once refusals such as "nahi chahiye" are taken out.
export function wantsParcel(text: string): boolean {
  const rest = tidy(text).replace(new RegExp(say.REFUSAL, 'gi'), ' ').replace(say.NEGATED_WORD, ' ');
  return say.WANTS_PARCEL.test(rest);
}

// "Cash only", "haan, cash mein hi dunga".
export const insistsOnCash = (text: string) => say.CASH_ONLY.test(tidy(text));

// Simple questions the agent can answer from the shipment itself.
export function questionIn(raw: string): 'amount' | 'where' | 'who' | null {
  const text = tidy(raw);
  if (say.ASKS_AMOUNT.test(text)) return 'amount';
  if (say.ASKS_WHERE.test(text)) return 'where';
  return say.ASKS_WHO.test(text) ? 'who' : null;
}

// "I don't want to cancel", "cancel mat karo".
export const keepsParcel = (text: string) => tidy(text).search(say.NOT_A_REFUSAL) >= 0;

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

// "Friday or Saturday" leaves the day open, so it has to be asked.
function offersChoice(text: string, read: (part: string) => string | null): boolean {
  const last = clauses(text).findLast((clause) => read(clause)) ?? '';
  const options = last.split(say.OR).map(read);
  return !options.includes(null) && new Set(options).size > 1;
}
const offersDays = (text: string, today = todayIst()) => offersChoice(text, (part) => readDate(part, today));

export function parseSlot(raw: string, today = todayIst()): Slot | null {
  const text = tidy(raw);
  return offersChoice(text, readSlot) ? null : pick(text, today, readSlot);
}
// Returns the date the customer named, even if it is not allowed. It is validated later.
export function parseDate(raw: string, today = todayIst()): string | null {
  const text = tidy(raw);
  return offersDays(text, today) ? null : pick(text, today, (clause) => readDate(clause, today));
}

const CLOCK_TIMES = [
  /\b(\d{1,2})(?::\d{2})?\s*(am|pm|baje|बजे|மணி|o'?clock)(?![A-Za-z])/i, // 5 pm, 8 baje
  /\b(\d{1,2}):\d{2}\b/, // 17:00
  /\b(?:between|from|after|around|by|before|at)\s+(\d{1,2})\b(?!\s*(?:days?|din|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec))/i,
  /\b(\d{1,2})\s*(?:ke baad|के बाद)/i,
];
// "2 to 4 pm" and "5 se 7 baje" are read by when they start.
const TIME_RANGE =
  /(?<![\d/-])(\d{1,2})(?::\d{2})?\s*(?:se|-|to|से)\s*(\d{1,2})(?::\d{2})?(?:\s*(am|pm|baje|बजे|மணி))?(?![\d/-])(?!\s*(?:days?|din|दिन|நாள்))/i;
const HOURS: Record<string, number> = {
  ...{ ek: 1, do: 2, teen: 3, char: 4, paanch: 5, panch: 5, che: 6, saat: 7, aath: 8, nau: 9, das: 10 },
  ...{ gyarah: 11, gyaarah: 11, barah: 12, baarah: 12 },
  ...{ एक: 1, दो: 2, तीन: 3, चार: 4, पाँच: 5, पांच: 5, छह: 6, सात: 7, आठ: 8, नौ: 9, दस: 10, ग्यारह: 11, बारह: 12 },
};
const SPOKEN_HOUR = new RegExp(String.raw`(?<!\p{L})(${Object.keys(HOURS).join('|')}) (?:baje|बजे)`, 'iu');

function readSlot(text: string): Slot | null {
  for (const [slot, pattern] of say.SLOT_WORDS) if (pattern.test(text)) return slot;
  const digits = text
    .replace(SPOKEN_HOUR, (_, hour: string) => `${HOURS[hour.toLowerCase()]} baje`)
    .replace(TIME_RANGE, (_, from: string, to: string, unit = '') =>
      unit.toLowerCase() === 'pm' && Number(from) < Number(to) && Number(to) < 12 ? `${from} pm` : `${from} baje`,
    );
  const time = CLOCK_TIMES.map((pattern) => digits.match(pattern)).find(Boolean);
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
  ...{ एक: 1, दो: 2, तीन: 3, இரண்டு: 2, ரெண்டு: 2, மூன்று: 3, மூணு: 3 },
};
const IN_DAYS = [
  /\b(?:in|after)\s+(\d{1,2}|one|two|three)\s+days?\b/i,
  /\b(\d{1,2}|two|three)\s+days?\s+later\b/i,
  /(?<![\p{L}\p{N}])(\d{1,2}|ek|do|teen|एक|दो|तीन)\s*(?:din|दिन)\s*(?:ke |के )?(?:baad|mein|बाद|में)/iu,
  /(\d{1,2}|இரண்டு|ரெண்டு|மூன்று|மூணு)\s*நாள்/i,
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
  if (day >= 0) {
    const ahead = (day - weekday(today) + 7) % 7;
    return addDays(today, ahead < 2 && say.NEXT.test(text) ? ahead + 7 : ahead);
  }
  return readCalendarDate(text, today);
}

// "28 Dec", "Dec 28", "28/12", or just "28th" and "28 ko".
function readCalendarDate(text: string, today: string): string | null {
  const [thisYear, thisMonth, thisDay] = today.split('-').map(Number);
  const dayFirst = text.match(new RegExp(String.raw`\b(\d{1,2})(?:st|nd|rd|th)?\s*(${MONTH})`, 'i'));
  const monthFirst = text.match(new RegExp(String.raw`\b(${MONTH})[a-z]*\.?\s+(\d{1,2})\b`, 'i'));
  const slashed = text.match(/\b(\d{1,2})\/(1[0-2]|0?[1-9])\b/);
  const dayOnly = text.match(/\b(\d{1,2})(?:st|nd|rd|th|(?:ஆம்|ம்|வது)?\s*(?:tarikh|tareekh|तारीख|தேதி)|\s+ko\b)/i);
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
  const text = tidy(raw);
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
  const request = asksForSlot(text, say.ABUSE, say.OFF_TOPIC);
  const rudeRequest = asksForSlot(text) && say.WANTS_PARCEL.test(text);
  if (say.ABUSE.test(text) && !request && !rudeRequest) return result('abuse');
  if (say.DISCOUNT.test(text.replace(say.NO_DISCOUNT_NEEDED, ' '))) return result('discount');
  if (say.OFF_TOPIC.test(text) && !request) return result('off_topic');

  const wanted = text.replace(say.NOT_A_REFUSAL, ' ').replace(say.NOT_PREPAID, ' ');
  if (say.BARE_REFUSAL.test(text) || (say.REFUSAL.test(wanted) && !asksForSlot(wanted, say.REFUSAL)))
    return result('refusal');
  if (say.PREPAID.test(wanted) && !insistsOnCash(text)) return result('prepaid');
  // "Kal shaam ko aana, gali ke bahar call karna" mentions a street but is about a slot.
  if (looksLikeAddress(raw) && !(date && slot && !/\d{6}/.test(text))) return result('address');
  if (date || slot || offersDays(text, today)) return result('reattempt');

  const answer = text.replace(say.HARMLESS_NO, ' ');
  if (say.NO.test(answer) || say.YES_THEN_NO.test(answer)) return result('no');
  // A yes with a "not" further along is unclear, so the question is asked again.
  if (isAgreement(text)) return result('yes');
  return result('unknown');
}
