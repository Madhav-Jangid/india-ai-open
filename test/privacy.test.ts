import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decrypt, encrypt, maskForLlm, redact } from '../src/lib/privacy.ts';

test('phone numbers are hidden however they are written', () => {
  const written = [
    ...['9876543210', '+919876543210', '+91 98765 43210', '91-98765-43210', '098765 43210', '9876 543 210'],
    ...['98765-43210', '(+91) 9876543210', '९८७६५४३२१०', '௯௮௭௬௫௪௩௨௧௦', '020-25671234'],
  ];
  for (const phone of written) {
    const hidden = redact(`call me on ${phone} please`);
    assert.match(hidden, /\[PHONE\]/, phone);
    assert.doesNotMatch(hidden, /\d{4}/, phone);
  }
});

test('pincodes, emails and keys are hidden; AWBs, dates and amounts are not', () => {
  assert.equal(redact('411001 or 411 001'), '[PIN] or [PIN]');
  assert.equal(redact('asha@example.com'), '[EMAIL]');
  assert.equal(redact('Bearer abc123'), 'Bearer [KEY]');
  const kept = 'DLV12345678 reattempt 2026-12-25 evening ₹1499';
  assert.equal(redact(kept), kept);
});

test('the model never sees a name, phone or house number', () => {
  const masked = maskForLlm('I am Asha Verma, flat 302, MG Road 411001, call 9876543210', 'Asha Verma');
  assert.doesNotMatch(masked, /Asha|Verma|302|411001|98765/);
});

test('TMS keys are stored encrypted', () => {
  const sealed = encrypt('tms-key');
  assert.doesNotMatch(sealed, /tms-key/);
  assert.equal(decrypt(sealed), 'tms-key');
});
