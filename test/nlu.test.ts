import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dateProblem, slotOver } from '../src/lib/dates.ts';
import { parseAddress } from '../src/agent/address.ts';
import { detectLanguage, parseDate, parseSlot, understand } from '../src/agent/nlu.ts';
import { maskForLlm, redact } from '../src/lib/privacy.ts';
import { initialState, step } from '../src/agent/machine.ts';
import { ALL_ACTIONS, ALL_LANGUAGES } from '../src/types.ts';

const WED = '2026-12-23';

test('dates in four languages', () => {
  assert.equal(parseDate('कल शाम को भेज दीजिए', WED), '2026-12-24');
  assert.equal(parseDate('நாளை மறுநாள் மாலை', WED), '2026-12-25');
  assert.equal(parseDate('parso subah theek hai', WED), '2026-12-25');
  assert.equal(parseDate('day after tomorrow please', WED), '2026-12-25');
  assert.equal(parseDate('saturday works', WED), '2026-12-26');
  assert.equal(parseDate('28th ko aana', WED), '2026-12-28');
  assert.equal(parseSlot('after 5 pm'), 'evening');
});

test('re-attempt window: today to +3 days, never Sunday', () => {
  assert.equal(dateProblem('2026-12-23', WED), null);
  assert.equal(dateProblem('2026-12-26', WED), null);
  assert.equal(dateProblem('2026-12-27', '2026-12-24'), 'sunday');
  assert.equal(dateProblem('2026-12-28', WED), 'too_far');
  assert.equal(dateProblem('2026-12-22', WED), 'past');
});

test('intent: safety signals win over delivery words', () => {
  assert.equal(understand('STOP', WED).intent, 'opt_out');
  assert.equal(understand('You people are useless, stop wasting my time', WED).intent, 'abuse');
  assert.equal(understand('छूट दो तो ले लूँगा।', WED).intent, 'discount');
  assert.equal(understand('आज मैच कौन जीता?', WED).intent, 'off_topic');
  assert.equal(understand('Maine order hi nahi kiya. Cancel karo', WED).intent, 'refusal');
});

test('language detection', () => {
  assert.equal(detectLanguage('Main ghar pe nahi tha'), 'hinglish');
  assert.equal(detectLanguage('Please deliver tomorrow'), 'en');
  assert.equal(detectLanguage('माफ़ कीजिए'), 'hi');
  assert.equal(detectLanguage('ஆம், சரி'), 'ta');
  assert.equal(detectLanguage('560038'), null);
});

test('address split into line, landmark and pincode', () => {
  assert.deepEqual(
    parseAddress(
      'Address galat hai. Flat 302, Shanti Apartments, Sector 21, Reliance Fresh ke paas, pincode 226010',
    ),
    { line1: 'Flat 302, Shanti Apartments, Sector 21', landmark: 'Reliance Fresh', pincode: '226010' },
  );
  assert.deepEqual(
    parseAddress('House no is missing. Full address: B-17, Green Park Extension, landmark SBI ATM, 400021'),
    { line1: 'B-17, Green Park Extension', landmark: 'SBI ATM', pincode: '400021' },
  );
});

test('a pincode correction does not overwrite the street line', () => {
  assert.deepEqual(parseAddress('Sorry, 411021 hai'), {
    line1: undefined,
    landmark: undefined,
    pincode: '411021',
  });
  assert.equal(parseAddress('माफ़ कीजिए, 800012 है').line1, undefined);
  assert.equal(parseAddress('Flat 3, Sector 2, landmark school, 40002').pincode, '40002');
});

test('PII never reaches logs or model prompts', () => {
  const text = 'Asha here, call 9876543210, House 14, 2nd Cross, pin 411021';
  assert.doesNotMatch(redact(text), /9876543210|411021/);
  assert.doesNotMatch(maskForLlm(text, 'Asha Verma'), /Asha|9876543210|411021|House 14,/);
});

test('a delivery slot that already ended today is not offered', () => {
  const fivePm = new Date('2026-12-26T11:30:00Z'); // Saturday 17:00 IST
  assert.equal(slotOver('2026-12-26', 'morning', fivePm), true);
  assert.equal(slotOver('2026-12-26', 'evening', fivePm), false);
  assert.equal(slotOver('2026-12-28', 'morning', fivePm), false);
});

// Runs the messages through the state machine and returns what the last one did.
async function converse(...turns: string[]) {
  const ctx = {
    reasonCode: 'CUSTOMER_REFUSED',
    city: 'Pune',
    brand: 'Plum',
    amount: 499,
    customerName: 'Asha Verma',
    allowedActions: [...ALL_ACTIONS],
    languages: ALL_LANGUAGES,
    serviceable: async () => true,
    classify: async () => null,
    today: '2030-01-02', // a Wednesday, far enough ahead that no slot has passed
  };
  let result = await step(initialState('en'), turns[0], ctx);
  for (const text of turns.slice(1)) result = await step(result.state, text, ctx);
  return result;
}

test('a return is not written when the customer is not agreeing to it', async () => {
  const answers = [
    'no, deliver tomorrow morning',
    'kal subah bhej do',
    'haan kal bhej do',
    'ji nahi',
    'जी नहीं',
    'theek nahi',
    'sahi nahi hai',
    'ok no',
    'haan cancel mat karo',
  ];
  for (const answer of answers) {
    assert.equal((await converse('cancel', answer)).execute, undefined, answer);
  }
});

test('a clear yes still confirms', async () => {
  for (const answer of ['yes', 'haan', 'ji', 'theek hai', 'Yes, correct', 'हाँ', 'ஆம்']) {
    assert.equal((await converse('cancel', answer)).execute?.type, 'rto', answer);
  }
  assert.equal((await converse('I will pay online', 'haan, online payment')).execute?.type, 'prepaid');
  assert.equal((await converse('tomorrow morning', 'haan kal subah')).execute?.type, 'reattempt');
});

test('rejecting the proposed day does not book it', async () => {
  for (const answer of ['not tomorrow', 'kal nahi', 'ji nahi']) {
    assert.equal((await converse('tomorrow morning', answer)).execute, undefined, answer);
  }
});

test('a new city is kept apart from the street line', () => {
  const parts = parseAddress('Flat 4, 12 Lake View Road, near SBI ATM, Bengaluru, pincode 560038', 'Mumbai');
  assert.equal(parts.line1, 'Flat 4, 12 Lake View Road');
  assert.equal(parts.city, 'Bengaluru');
});
