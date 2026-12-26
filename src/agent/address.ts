import type { AddressParts } from '../types.ts';

const STREET_WORD =
  /\b(flat|house|plot|door|floor|sector|street|road|lane|cross|nagar|colony|apartments?|society|block|gali|makan|villa|enclave|vihar|marg)\b|मकान|गली|नगर|कॉलोनी|தெரு|நகர்/i;

// Lets a customer move the parcel to another city without it landing in the street line.
const CITIES = new Set([
  ...(
    'ahmedabad bengaluru bangalore bhopal chandigarh chennai coimbatore delhi faridabad ghaziabad gurgaon ' +
    'gurugram hyderabad indore jaipur kanpur kochi kolkata lucknow ludhiana mumbai nagpur noida patna pune ' +
    'surat thane vadodara visakhapatnam'
  ).split(' '),
  'new delhi',
]);

const PIN_WORD = String.raw`(?:pin\s*-?\s*code|pincode|pin|पिन\s*कोड|பின்\s*கோடு)`;

export function parsePincode(text: string, expecting = false): string | null {
  const labelled = text.match(new RegExp(PIN_WORD + String.raw`\D{0,12}?(\d{4,8})(?!\d)`, 'i'));
  if (labelled) return labelled[1];
  const six = text.match(/(?<!\d)\d{6}(?!\d)/);
  if (six) return six[0];
  return expecting ? (text.match(/(?<![\d-])\d{4,8}(?!\d)/)?.[0] ?? null) : null;
}

const LANDMARK_PATTERNS = [
  /^(?:near(?:by)?|opp(?:osite|\.)?|behind|beside|next to|landmark(?: is)?[:\s])\s*(.+)$/i,
  /^(.+?)\s+(?:ke paas|ke pas|ke samne|ke saamne|ke peeche|के पास|के सामने|के पीछे|அருகில்|அருகே|எதிரில்|பின்னால்)$/i,
];

// Splits "Flat 302, Shanti Apartments, near SBI ATM, pincode 560038" into fields.
export function parseAddress(text: string, city = ''): AddressParts {
  const bare = text.match(/[,;]\s*(\d{4,8})\s*[.।]?\s*$/)?.[1];
  const pincode = parsePincode(text) ?? bare;
  let body = text.replace(new RegExp(`(?:${PIN_WORD})\\s*(?:is|:|-)?\\s*\\d{4,8}`, 'gi'), '');
  if (pincode) body = body.replace(new RegExp(`(?<!\\d)${pincode}(?!\\d)`, 'g'), '');

  // Drop lead-in sentences such as "Address galat hai." and labels such as "Full address:".
  const sentences = body.split(/(?<!\b(?:no|st|rd|h|opp|dr|mr))[.।!?]\s+/i);
  while (sentences.length > 1 && !/[\d,]/.test(sentences[0])) sentences.shift();
  body = sentences
    .join('. ')
    .replace(/^.*?\b(?:full|correct|new|sahi)?\s*address\s*(?:is\b|:|-)\s*/i, '')
    .replace(/^.*?(?:\bit is\b|पता\s*(?:है)?\s*:|முகவரி\s*:)\s*/i, '');

  let landmark: string | undefined;
  let newCity: string | undefined;
  const lines: string[] = [];
  for (const raw of body.split(/[,;\n]/)) {
    const segment = raw.trim().replace(/[\s.।]+$/, '');
    if (!segment || segment.toLowerCase() === city.toLowerCase()) continue;
    if (CITIES.has(segment.toLowerCase())) {
      newCity = segment;
      continue;
    }
    const match = LANDMARK_PATTERNS.map((re) => segment.match(re)).find(Boolean);
    if (match) landmark = match[1].replace(/^(is|:)\s*/i, '').trim();
    else lines.push(segment);
  }
  let line1 = lines.join(', ').replace(/^(my |our )?(house|home|flat|address)( is|:)\s+(?=\d)/i, '');
  // A landmark written without a comma: "45 Gandhi Road behind the temple".
  const inline = landmark
    ? null
    : line1.match(/^(.*?\S)\s+(?:near|behind|opposite|opp\.?|next to|beside)\s+([^,]+)$/i);
  if (inline) [line1, landmark] = [inline[1], inline[2].trim()];
  // A real street line has a number or a street word. "Sorry, hai" has neither.
  const isStreetLine = line1.length >= 8 && (/\d/.test(line1) || (lines.length >= 2 && STREET_WORD.test(line1)));
  return { line1: isStreetLine ? line1 : undefined, landmark, pincode, ...(newCity && { city: newCity }) };
}

export function looksLikeAddress(text: string): boolean {
  if (parsePincode(text)) return true;
  if (STREET_WORD.test(text) || /\blandmark\b/i.test(text)) return true;
  return /\d/.test(text) && text.split(',').length >= 3;
}
