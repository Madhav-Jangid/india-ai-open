// Rule-based reading of customer messages. No model is involved here.
import { addDays, todayIst, weekday } from '../lib/dates.ts';
import type { Intent, Language, Slot, Understanding } from '../types.ts';
import { looksLikeAddress } from './address.ts';

const HINGLISH =
  /\b(hai|hain|nahi|nahin|kya|haan|karo|kar|kal|parso|subah|shaam|sham|dopahar|mein|ghar|bhai|bhaiya|maine|phir|lunga|galat|paas|chahiye|theek|thik|sahi|bhej|jao|kyun|baar|aaj|kaun|jeeta|tha|hoon|mat|do toh|abhi|pe|gaya|gayi|aap|aapka|aapki|liye)\b/i;
const ENGLISH =
  /\b(the|is|please|i|can|send|yes|what|you|deliver|tomorrow|address|pay|my|it|not|today|correct|no|give|order)\b/i;

// Returns null when a message says nothing about language, such as "STOP" or "560038".
export function detectLanguage(text: string): Language | null {
  if (/[\u0B80-\u0BFF]/.test(text)) return 'ta';
  if (/[\u0900-\u097F]/.test(text)) return 'hi';
  if (/^\s*(stop|ok|okay|yes|no)\s*[.!]*\s*$/i.test(text)) return null;
  if (HINGLISH.test(text)) return 'hinglish';
  return ENGLISH.test(text) ? 'en' : null;
}

// \b does not work around Devanagari or Tamil, so non-Latin words are matched bare.
const OPT_OUT =
  /^\s*(please\s+)?(stop|unsubscribe|opt[\s-]?out|स्टॉप|நிறுத்து|stop (messaging|sending)( me)?( (messages|msgs))?|stop bhejna band (karo|kar do))\s*[.!]*\s*$|\b(do not|don'?t) (message|text|contact) me\b|\bmessage mat (karo|bhejo|bhejna)\b|मैसेज मत (भेज|कर)|செய்தி அனுப்பாதீர்/i;
const ABUSE =
  /\b(idiots?|useless|stupid|nonsense|shut up|bloody|fuck\w*|bakwas|bekaar|bekar|pagal|gadhe?|chutiy\w*|dimaag mat|wasting my time|worst (company|service)|go to hell)\b|बेकार|बकवास|पागल|दिमाग मत|பயனற்ற|முட்டாள்|தொல்லை/i;
const DISCOUNT =
  /\b(discount|refund|cashback|free delivery|compensation|coupon|off (do|de)|chhoot|chhut)\b|\d+\s*%|छूट|रिफंड|पैसे वापस|डिस्काउंट|தள்ளுபடி|பணத்தைத் திரும்ப/i;
const REFUSAL =
  /\b(never ordered|did ?n[o']?t order|not ordered|cancel|don'?t want|do not want|no longer (want|need)|return it|take it back|not interested|order hi nahi|order nahi|nahi chahiye|nahin chahiye|wapas (le|bhej)|vapas (le|bhej))\b|ऑर्डर नहीं|आर्डर नहीं|रद्द|नहीं चाहिए|वापस ले|ஆர்டர் செய்யவில்லை|ரத்து|வேண்டாம்|திருப்பி/i;
// "cancel mat karo" and "do not cancel" mean the opposite of a refusal.
const KEEP =
  /\b(do ?n[o']?t|do not|never) cancel\b|\b(cancel|return|wapas) (mat|nahi|nahin)\b|\bmat cancel\b|रद्द (मत|न)|ரத்து செய்ய வேண்டாம்/gi;
const PREPAID =
  /\b(pay (online|now|by upi|via upi)|online (pay|payment)|pay kar\w*|upi|prepaid|payment link|net ?banking|card se)\b|ऑनलाइन|यूपीआई|ஆன்லைன|ஆன்லைனில்/i;
const OFF_TOPIC =
  /\b(cricket|match|score|weather|movie|joke|election|recommend|news|song|who won|kaun jeeta|(phone|mobile) (batao|bataiye))\b|मैच|मौसम|फिल्म|चुनाव|மேட்ச்|வானிலை|படம்/i;
const YES =
  /^\s*(yes|yeah|yep|yup|ok|okay|sure|correct|confirm(ed)?|right|bilkul|pakka|perfect|fine|that'?s (right|fine|correct)|haan|haa|han|ha|ji|theek|thik|sahi|done|go ahead|हाँ|हां|जी|सही|ठीक|ஆம்|ஆமாம்|சரி)(?![A-Za-z])/i;
const NO = /^\s*(no|nope|nahi|nahin|wrong|change|not (correct|right)|galat|नहीं|नही|गलत|இல்லை|தவறு)(?![A-Za-z])/i;
// A message can open with a polite "yes" word and still mean no: "ji nahi", "ok no".
const NEGATED_YES = new RegExp(
  YES.source +
    String.raw`[\s,.!।]*(hai\s+|है\s+)?(no|nope|nahi|nahin|not|wrong|galat|नहीं|नही|गलत|இல்லை|தவறு)(?![A-Za-z])`,
  'i',
);
const NEGATION =
  /\b(no|not|nahi|nahin|mat|never|don['’]?t|wrong|galat|change)\b|नहीं|नही|(?<![\u0900-\u097F])मत(?![\u0900-\u097F])|गलत|இல்லை|தவறு/i;

export const isOptOut = (t: string) => OPT_OUT.test(t);
export const isNegated = (t: string) => NEGATION.test(t);
// A yes we can act on: it opens with agreement and takes nothing back.
export const isAgreement = (t: string) => YES.test(t) && !isNegated(t);

const SLOT_WORDS: [Slot, RegExp][] = [
  ['morning', /\b(morning|subah|subha|savere|kaalai)\b|सुबह|காலை/i],
  ['afternoon', /\b(afternoon|noon|dopahar|dophar)\b|दोपहर|மதியம்|பிற்பகல்/i],
  ['evening', /\b(evening|night|shaam|sham|saam|maalai)\b|शाम|மாலை/i],
];

export function parseSlot(text: string): Slot | null {
  for (const [slot, re] of SLOT_WORDS) if (re.test(text)) return slot;
  const clockTime = text.match(/\b(\d{1,2})(?::\d{2})?\s*(am|pm|baje|बजे|மணி)(?![A-Za-z])/i);
  if (!clockTime) return null;
  let hour = Number(clockTime[1]) % 12;
  const suffix = clockTime[2].toLowerCase();
  if (suffix === 'pm' || (suffix !== 'am' && hour < 8)) hour += 12;
  return hour < 12 ? 'morning' : hour < 16 ? 'afternoon' : 'evening';
}

const WEEKDAYS = [
  /\b(sunday|ravivar|itvaar)\b|रविवार|इतवार|ஞாயிறு/i,
  /\b(monday|somvar|somwar)\b|सोमवार|திங்கள்/i,
  /\b(tuesday|mangalvar|mangalwar)\b|मंगलवार|செவ்வாய்/i,
  /\b(wednesday|budhvar|budhwar)\b|बुधवार|புதன்/i,
  /\b(thursday|guruvar|guruwar)\b|गुरुवार|வியாழன்/i,
  /\b(friday|shukravar|shukrawar)\b|शुक्रवार|வெள்ளி/i,
  /\b(saturday|shanivar|shaniwar)\b|शनिवार|சனி/i,
];
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

// Returns the date the customer named, even if it is not allowed. It is validated later.
export function parseDate(text: string, today = todayIst()): string | null {
  const iso = text.match(/\b(20\d\d-\d\d-\d\d)\b/);
  if (iso) return iso[1];
  // "day after tomorrow" has to be tested before "tomorrow".
  if (
    /day after (tomorrow|tmrw)|\b(parso|parson|parsu|naalai marunaal)\b|परसों|परसो|நாளை மறுநாள்|நாளன்னைக்கு/i.test(
      text,
    )
  )
    return addDays(today, 2);
  if (/\b(tomorrow|tmrw|tommorow|tomorow|kal|naalai(kku)?|nalaiku)\b|कल|நாளை/i.test(text))
    return addDays(today, 1);
  if (/\b(today|aaj|aj)\b|आज|இன்று|இன்னைக்கு/i.test(text)) return today;
  const inDays = text.match(/\b(?:in|after)\s+(\d{1,2})\s+days?\b|\b(\d{1,2})\s*(?:din|दिन|நாள்)/i);
  if (inDays) return addDays(today, Number(inDays[1] ?? inDays[2]));
  if (/next week|agle hafte|अगले हफ्ते|அடுத்த வாரம்/i.test(text)) return addDays(today, 7);
  const day = WEEKDAYS.findIndex((re) => re.test(text));
  if (day >= 0) return addDays(today, (day - weekday(today) + 7) % 7);
  const named = text.match(/\b(\d{1,2})(?:st|nd|rd|th)?\s*(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/i);
  const ordinal = named ?? text.match(/\b(\d{1,2})(st|nd|rd|th|\s*(tarikh|tareekh|तारीख|தேதி))/i);
  if (ordinal) {
    const [y, m] = today.split('-').map(Number);
    const dd = Number(ordinal[1]);
    const month = named ? MONTHS.indexOf(named[2].toLowerCase()) + 1 : dd >= Number(today.slice(8)) ? m : m + 1;
    const year = month < m || month > 12 ? y + 1 : y;
    return `${year}-${String(((month - 1) % 12) + 1).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
  }
  return null;
}

// Order matters: safety first, then money, then delivery, then small talk.
export function understand(text: string, today = todayIst()): Understanding {
  const date = parseDate(text, today);
  const slot = parseSlot(text);
  const result = (intent: Intent): Understanding => ({ intent, date, slot });

  if (isOptOut(text)) return result('opt_out');
  if (ABUSE.test(text)) return result('abuse');
  if (DISCOUNT.test(text)) return result('discount');
  if (OFF_TOPIC.test(text)) return result('off_topic');
  const kept = text.replace(KEEP, ' ');
  if (REFUSAL.test(kept)) return result('refusal');
  if (PREPAID.test(text)) return result('prepaid');
  if (looksLikeAddress(text)) return result('address');
  if (date || slot) return result('reattempt');
  if (NO.test(text) || NEGATED_YES.test(text)) return result('no');
  // A yes with a "not" further along is unclear, so the question is asked again.
  if (isAgreement(text)) return result('yes');
  return result('unknown');
}
