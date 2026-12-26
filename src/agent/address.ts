// Splits a typed address into the fields the TMS needs: street line, landmark, city, pincode.
import { latinDigits } from '../lib/privacy.ts';
import type { AddressParts } from '../types.ts';

const STREET_WORD =
  /\b(flat|house|plot|door|floor|sector|street|road|lane|cross|nagar|colony|apartments?|society|block|gali|makan|villa|enclave|vihar|marg)\b|मकान|गली|नगर|कॉलोनी|தெரு|நகர்/i;

// Lets a customer move the parcel to another city without it landing in the street line.
const CITIES = new Map<string, string>([
  ...(
    'Ahmedabad Bengaluru Bangalore Bhopal Chandigarh Chennai Coimbatore Delhi Faridabad Ghaziabad Gurgaon ' +
    'Gurugram Hyderabad Indore Jaipur Kanpur Kochi Kolkata Lucknow Ludhiana Madurai Mumbai Nagpur Noida Patna ' +
    'Pune Surat Thane Vadodara Visakhapatnam'
  )
    .split(' ')
    .map((name): [string, string] => [name.toLowerCase(), name]),
  ['new delhi', 'New Delhi'],
  // The TMS stores city names in English.
  ...Object.entries({ दिल्ली: 'Delhi', मुंबई: 'Mumbai', पुणे: 'Pune', लखनऊ: 'Lucknow', पटना: 'Patna' }),
  ...Object.entries({ जयपुर: 'Jaipur', कानपुर: 'Kanpur', नोएडा: 'Noida', बेंगलुरु: 'Bengaluru', हैदराबाद: 'Hyderabad' }),
  ...Object.entries({ சென்னை: 'Chennai', கோயம்புத்தூர்: 'Coimbatore', மதுரை: 'Madurai', பெங்களூரு: 'Bengaluru' }),
  ...Object.entries({ மும்பை: 'Mumbai', புனே: 'Pune', ஹைதராபாத்: 'Hyderabad', கொல்கத்தா: 'Kolkata', டெல்லி: 'Delhi' }),
]);
const STATE =
  /^(maharashtra|karnataka|tamil ?nadu|telangana|andhra pradesh|kerala|gujarat|rajasthan|uttar pradesh|madhya pradesh|bihar|west bengal|punjab|haryana|india)$/i;

const PIN_WORD = String.raw`(?:pin\s*-?\s*code|pincode|pin|पिन(?:\s*कोड)?|பின்(?:\s*கோடு)?)`;

// "४११०१४" and "411 014" are both ways to write 411014.
const tidyDigits = (text: string) =>
  latinDigits(text).replace(/(?<![\d+])([1-9]\d{2})[ -](\d{3})(?=\s*(?:[.,।]|$))/g, '$1$2');

export function parsePincode(raw: string, expecting = false): string | null {
  const text = tidyDigits(raw);
  const labelled = text.match(new RegExp(PIN_WORD + String.raw`\D{0,12}?(\d{4,8})(?!\d)`, 'i'));
  if (labelled) return labelled[1];
  const six = text.match(/(?<!\d)\d{6}(?!\d)/);
  if (six) return six[0];
  return expecting ? (text.match(/(?<![\d-])\d{4,8}(?!\d)/)?.[0] ?? null) : null;
}

const LANDMARK_PATTERNS = [
  /^(?:near(?:by)?|opp(?:osite|\.)?|behind|beside|next to|(?:the )?landmark(?: is| should be)?\s*[:-]?|लैंडमार्क\s*[:-]?|அடையாளம்\s*[:-]?)\s+(.+)$/i,
  /^ghar ke (?:paas|pas|samne)\s+(.+?)(?: hai)?$/i,
  /^(?:there(?:'s| is) (?:an? )?)?(.+?)\s+(?:ke (?:paas|pas|samne|saamne|peeche)(?: hai)?|के (?:पास|सामने|पीछे)(?: है)?|அருகில்|அருகே|எதிரில்|எதிர்ல|பின்னால்|பின்னாடி|பக்கத்தில்|பக்கத்தில|பக்கத்துல|கிட்ட|pakkathu?\w*|ethir(?:la|il)|pinnadi|arugil|(?:is )?nearby|is the landmark)$/i,
];
// Words around an address that are not part of it: "My new address is", "It is", "पता:".
const LEAD_IN =
  /^.*?\b(?:(?:my|mera|new|naya|full|correct|sahi)\s+)?address\b\s*(?:is\b|hai\b|:|-)?\s*(?=[^,]{0,25}\d)|^.*?\b(?:it'?s|it is|use this)\b\s*:?\s*(?=[^,]{0,25}\d)|^(?:मेरा\s+|नया\s+|सही\s+|पूरा\s+)*पता\s*(?:है)?\s*[:,-]?\s*(?=[^,]{0,25}\d)|^(?:(?:புது|புதிய|சரியான|என்|என்னோட)\s+)*(?:முகவரி|அட்ரஸ்)\s*[:,-]?\s*(?=[^,]{0,25}\d)|^(?:my |our )?(?:house|home|flat)(?: (?:no|number))?\s*(?:is|:)\s+(?=\S*\s*\d)/i;
const FILLER = /^(?:hai|है|is|ok|okay|thanks|thank you|please|the|yes|no|sorry)$/i;
const PHONE = /(?:\+?91[\s-]?)?(?<!\d)[6-9]\d{4}[\s-]?\d{5}(?!\d)/g;
const ASKS_FOR_CALL = /\b(?:call|phone|mobile|contact)\b/i;
// "Makan 12 gali 4 Gandhi Nagar Hanuman mandir ke paas": a street with no comma after it.
const STREET_THEN_LANDMARK =
  /^(.*\d.*\b(?:nagar|colony|road|street|lane|society|apartments?|vihar|marg|gali \d+|sector \d+)|.*\d.*(?:नगर|कॉलोनी|गली \d+))\s+(.+)$/i;

// Splits "Flat 302, Shanti Apartments, near SBI ATM, pincode 560038" into fields.
export function parseAddress(raw: string, city = ''): AddressParts {
  const text = tidyDigits(raw).replace(PHONE, ' ');
  const lastNumber = text.match(/[,;]\s*(\d{4,8})\s*[.।]?\s*$/)?.[1];
  const pincode = parsePincode(text) ?? lastNumber;

  let landmark: string | undefined;
  let newCity: string | undefined;
  const lines: string[] = [];
  for (const part of addressText(text, pincode).split(/[,;\n]/)) {
    let segment = part.trim().replace(/^[\s.:-]+|[\s.।:-]+$/g, '');
    // "near HDFC Bank Pune": the city is stored on its own.
    if (city && segment.toLowerCase().endsWith(` ${city.toLowerCase()}`)) {
      segment = segment.slice(0, -city.length).trim();
    }
    if (!segment || FILLER.test(segment) || STATE.test(segment) || segment.toLowerCase() === city.toLowerCase())
      continue;
    if (ASKS_FOR_CALL.test(segment) && !STREET_WORD.test(segment)) continue;
    const knownCity = CITIES.get(segment.toLowerCase());
    if (knownCity) {
      if (knownCity !== city) newCity = knownCity;
      continue;
    }
    const match = LANDMARK_PATTERNS.map((pattern) => segment.match(pattern)).find(Boolean);
    if (!match) {
      lines.push(segment);
      continue;
    }
    landmark = match[1].replace(/^(is|:)\s*/i, '').trim();
    const joined = landmark.match(STREET_THEN_LANDMARK);
    if (joined) {
      lines.push(joined[1]);
      landmark = joined[2];
    }
  }

  let line1 = lines.join(', ');
  // A landmark written without a comma: "45 Gandhi Road behind the temple".
  const inline = landmark
    ? null
    : line1.match(/^(.*?\S)\s+(?:near|behind|opposite|opp\.?|next to|beside)\s+([^,]+)$/i);
  if (inline) [line1, landmark] = [inline[1], inline[2].trim()];
  // A real street line has a number or a street word. "Sorry, hai" has neither.
  const isStreetLine = line1.length >= 8 && (/\d/.test(line1) || (lines.length >= 2 && STREET_WORD.test(line1)));
  return { line1: isStreetLine ? line1 : undefined, landmark, pincode, ...(newCity && { city: newCity }) };
}

// Removes lead-in words, the pincode and sentences that carry no part of an address.
function addressText(text: string, pincode?: string): string {
  let body = text
    .replace(LEAD_IN, '')
    .replace(new RegExp(String.raw`${PIN_WORD}\s*(?:is|:|-)?\s*\d{4,8}(?:\s*(?:hai|है))?`, 'gi'), '')
    .replace(/\blandmark (?:is )?(?:wrong|galat(?: hai)?)[,.]?\s*(?:it(?:'s| is))?\s*/i, 'landmark ');
  if (pincode) body = body.replace(new RegExp(String.raw`(?<!\d)${pincode}(?!\d)(?:\s*(?:hai|है))?`, 'g'), '');

  const sentences = body.split(/(?<!\b(?:no|st|rd|h|opp|dr|mr))[.।!?]\s+/i);
  const isLandmark = (sentence: string) => LANDMARK_PATTERNS.some((pattern) => pattern.test(sentence.trim()));
  while (sentences.length > 1 && !/[\d,]/.test(sentences[0]) && !isLandmark(sentences[0])) sentences.shift();
  return sentences
    .filter((sentence) => /[\d,]/.test(sentence) || STREET_WORD.test(sentence) || isLandmark(sentence))
    .join(', ')
    .replace(LEAD_IN, '');
}

const HOUSE_WORD =
  /\b(?:flat|house|door|plot|makan|h\.? ?no|ghar|number)\b|फ्लैट|फ़्लैट|मकान|घर|नंबर|வீட்டு|வீடு|பிளாட்|ஃபிளாட்|நம்பர்/i;
const OTHER_NUMBER = /\d{5}|\b(?:gali|sector|street|road|floor|lane|cross)\b|गली|தெரு/i;
const NUMBER = String.raw`(?<![\d\p{L}])[A-Za-z]?-?\d{1,4}[A-Za-z]?(?:\/\d+)?(?![\d\p{L}])`;
const NOT_THIS_NUMBER = new RegExp(
  String.raw`\bnot\s+(?:\w+\s+)?(${NUMBER})|(${NUMBER})\s*(?:nahi|nhi|nahin|नहीं|இல்லை|இல்ல)`,
  'giu',
);

// "No, it's flat 9 not 7" said about line1 changes one number in it. Returns the new
// line, or null when it is not clear which number is meant.
export function correctHouseNumber(raw: string, line1: string): string | null {
  const text = latinDigits(raw);
  if (!HOUSE_WORD.test(text) || OTHER_NUMBER.test(text)) return null;
  const ruledOut = [...text.matchAll(NOT_THIS_NUMBER)].map((match) => match[1] ?? match[2]);
  const numbers = text.replace(NOT_THIS_NUMBER, ' ').match(new RegExp(NUMBER, 'gu')) ?? [];
  if (numbers.length !== 1 || ruledOut.length > 1) return null;
  const old = ruledOut.length
    ? new RegExp(String.raw`(?<![\d\p{L}])${ruledOut[0]}(?![\d\p{L}])`, 'iu')
    : new RegExp(NUMBER, 'u');
  return old.test(line1) ? line1.replace(old, numbers[0]) : null;
}

// Says the address is wrong or has changed, without giving the new one.
export const wantsAddressChange = (text: string) =>
  !/\d/.test(text) &&
  !/\b(no|not|nahi|nahin)\b|नहीं|இல்லை/i.test(text) &&
  /\baddress\b.*\b(change|update|wrong|incorrect|galat|badal\w*|new|incomplete)\b|\b(change|update|wrong|galat|new|naya|incorrect)\b.*\baddress\b|\b(shifted|moved)\b|पता.*(बदल|गलत|नया)|முகவரி.*(மாற்ற|மாறி|தவறு)/i.test(
    text,
  );

export function looksLikeAddress(text: string): boolean {
  if (parsePincode(text)) return true;
  if (STREET_WORD.test(text) || /\blandmark\b/i.test(text)) return true;
  return /\d/.test(text) && text.split(',').length >= 3;
}
