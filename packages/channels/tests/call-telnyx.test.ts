/** The second form of the telephone, Telnyx's: who is believed, what is taken from a form, and what a script becomes in XML. Decision 0130. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cryptoRegistry, type PrivateKey } from '@ameen/kernel';
import { CALL_LIMITS, TELNYX_KEY, createTelnyxLine, type CallHeaders, type Script } from '../src/index.js';

const NOW = Date.UTC(2027, 0, 1, 12);
const line = createTelnyxLine();
const pair = cryptoRegistry.generateSigningKeyPair('ed25519', { kid: 'provider' });
const other = cryptoRegistry.generateSigningKeyPair('ed25519', { kid: 'provider' });
/** As the portal shows it: the last 32 bytes of the key's own form. */
const KEY = Buffer.from(cryptoRegistry.exportPublicKey(pair.publicKey).spki, 'base64url').subarray(-32).toString('base64');
const bytes = (fields: Readonly<Record<string, string>> | string): Uint8Array => new TextEncoder().encode(typeof fields === 'string' ? fields : new URLSearchParams(fields).toString());
const CALL = 'v3:made-up_call-0000000001';
const BODY = bytes({ CallSid: CALL, From: '+971500000001', To: '+97145550100', Digits: '1' });
function signed(body: Uint8Array, { at = NOW / 1000, by = pair.privateKey, over = body }: { readonly at?: number | string; readonly by?: PrivateKey<'ed25519'>; readonly over?: Uint8Array } = {}): CallHeaders {
  const { value } = cryptoRegistry.sign(by, Buffer.concat([Buffer.from(`${at}|`), over]));
  return { 'telnyx-timestamp': String(at), 'telnyx-signature-ed25519': Buffer.from(value, 'base64url').toString('base64') };
}

test('Telnyx: a request is believed when its account signed the time and these very bytes, just now, and by nothing less', () => {
  const check = (headers: CallHeaders, body = BODY, key = KEY): void => line.check({ key, bytes: body, headers, now: NOW });
  check(signed(BODY));
  const good = signed(BODY);
  const signature = String(good['telnyx-signature-ed25519']);
  const refused: Readonly<Record<string, readonly [reason: string, headers: CallHeaders, body?: Uint8Array, key?: string]>> = {
    'no headers': ['no_signature', {}],
    'no time': ['no_signature', { ...good, 'telnyx-timestamp': undefined }],
    'no signature': ['no_signature', { ...good, 'telnyx-signature-ed25519': undefined }],
    'a signature that came twice': ['no_signature', { ...good, 'telnyx-signature-ed25519': [signature, signature] }],
    'a signature cut short': ['no_signature', { ...good, 'telnyx-signature-ed25519': signature.slice(0, 40) }],
    'a token as the other provider sends it': ['no_signature', { authorization: 'Bearer a.b.c' }],
    'no key is set': ['no_key', good, BODY, ''],
    'a key that is none': ['no_key', good, BODY, 'x'.repeat(44)],
    'a key with which anything can be signed': ['no_key', good, BODY, Buffer.concat([Buffer.from([1]), Buffer.alloc(31)]).toString('base64')],
    'another account': ['signature', signed(BODY, { by: other.privateKey })],
    'another body': ['signature', good, bytes({ CallSid: CALL, Digits: '2' })],
    'the same fields in another order': ['signature', good, bytes({ To: '+97145550100', CallSid: CALL, From: '+971500000001', Digits: '1' })],
    'another time than the signed one': ['signature', { ...good, 'telnyx-timestamp': String(NOW / 1000 + 1) }],
    'too old': ['time', signed(BODY, { at: (NOW - CALL_LIMITS.signedMs - 1000) / 1000 })],
    'from the future': ['time', signed(BODY, { at: (NOW + CALL_LIMITS.signedMs + 1000) / 1000 })],
    'a time that is no number': ['no_signature', signed(BODY, { at: 'now' })],
  };
  for (const [name, [reason, headers, body, key]] of Object.entries(refused)) assert.throws(() => check(headers, body, key), (error: any) => error.code === 'unauthenticated' && error.details.reason === reason, name);
  assert.ok(TELNYX_KEY.test(KEY));
});

test('Telnyx: of a call its id and the number that was called are taken, and never who calls; a field that is there twice is not there', () => {
  assert.deepEqual(line.readCall(BODY), { call: CALL, to: '97145550100' });
  for (const body of ['', '{"CallSid":"v3:11111111"}', `To=%2B97145550100`, `CallSid=x%20y11111111&To=97145550100`, `CallSid=${CALL}&To=sip%3Ame`, `CallSid=${CALL}&To=97145550100&To=97145550101`, `CallSid=${CALL}&CallSid=v3:22222222&To=97145550100`]) assert.equal(line.readCall(bytes(body)), undefined, body);
  assert.equal(line.readCall(new Uint8Array([0xff, 0xfe])), undefined);
  assert.deepEqual(['initiated', 'in-progress', 'completed', 'busy', 'no-answer', 'canceled', 'failed'].map((CallStatus) => line.readEvent(bytes({ CallSid: CALL, CallStatus }))?.over), [false, false, true, true, true, true, true]);
  assert.equal(line.readEvent(BODY)?.over, false);
});

test('Telnyx: the certainty is a mean over all words, so a high one says nothing and is left out, and a low one says that something was heard badly', () => {
  const step = (more: Readonly<Record<string, string>>) => line.readStep(bytes({ CallSid: CALL, ...more }))?.caught;
  assert.deepEqual(step({ Digits: '20417', SpeechResult: 'two', Confidence: '0.9' }), { kind: 'keys', keys: '20417' });
  for (const Confidence of ['1', '0.99', '0.8', '', ' ', 'high', '-1', '7', 'NaN']) assert.deepEqual(step({ SpeechResult: ' yes, confirm ', Confidence }), { kind: 'words', text: 'yes, confirm' }, Confidence);
  assert.deepEqual(step({ SpeechResult: 'yes' }), { kind: 'words', text: 'yes' });
  assert.deepEqual(step({ SpeechResult: 'yes', Confidence: '0.79' }), { kind: 'words', text: 'yes', certainty: 0.79 });
  assert.deepEqual(step({ SpeechResult: 'yes', Confidence: '0' }), { kind: 'words', text: 'yes', certainty: 0 });
  // Silence: the script goes on to where we are asked again, or the result of it is empty.
  for (const more of [{}, { Digits: '' }, { Digits: '', SpeechResult: ' ' }]) assert.deepEqual(step(more), { kind: 'nothing' });
  assert.deepEqual(step({ Digits: '1a' }), { kind: 'lost' });
  assert.equal(line.readStep(bytes({ Digits: '1' })), undefined);
});

const write = (script: Script): string => String(line.write(script, { call: CALL, stepUrl: (step) => `https://shop.example/v1/calls/step?n=${step}&x='1'`, cut: () => 'never' }));
const inside = (xml: string): string => /^<\?xml version="1\.0" encoding="UTF-8"\?><Response>(.*)<\/Response>$/su.exec(xml)?.[1] ?? assert.fail(xml);

test('Telnyx: a question is said before anybody listens, what may be interrupted while they do, and behind it stands the way to ask again', () => {
  const at = (step: number): string => `https://shop.example/v1/calls/step?n=${step}&#38;x=&#39;1&#39;`;
  assert.equal(inside(write([
    { kind: 'say', text: 'First.', locale: 'en' }, { kind: 'say', text: 'Is it so?', locale: 'en', whole: true }, { kind: 'say', text: 'مرحباً', locale: 'ar-EG' },
    { kind: 'listen', step: 4, locale: 'ar-EG', speech: true, one: false },
  ])), `<Say voice="Telnyx.Ultra.Clara">First.</Say><Say voice="Telnyx.Ultra.Clara">Is it so?</Say><Gather input="dtmf speech" action="${at(4)}" timeout="5" maxDigits="20" finishOnKey="#" speechTimeout="2" transcriptionEngine="Google" language="ar"><Say voice="Telnyx.Bayan.Ahmed">مرحباً</Say></Gather><Redirect method="POST">${at(4)}</Redirect>`);
  // Before the agreement nothing is made into text.
  const keys = inside(write([{ kind: 'say', text: 'Agree?', locale: 'en', whole: true }, { kind: 'listen', step: 1, locale: 'en', speech: false, one: true }]));
  assert.match(keys, /^<Say [^>]*>Agree\?<\/Say><Gather input="dtmf" action="[^"]*" timeout="10" numDigits="1" finishOnKey=""><\/Gather><Redirect /);
  assert.doesNotMatch(keys, /speech|transcription|language/);
  assert.match(write([{ kind: 'listen', step: 1, locale: 'en', speech: true, one: false, digits: 8 }]), /timeout="10" numDigits="8" finishOnKey="#"/, 'whoever copies digits has longer');
  assert.equal(inside(write([{ kind: 'say', text: 'One moment.', locale: 'en' }, { kind: 'again', step: 2, locale: 'en' }])), `<Say voice="Telnyx.Ultra.Clara">One moment.</Say><Redirect method="POST">${at(2)}</Redirect>`);
  assert.match(inside(write([{ kind: 'say', text: 'Goodbye.', locale: 'en' }])), /<\/Say><Hangup\/>$/);
  assert.equal(inside(String(line.nothing)), '');
});

test('Telnyx: no text becomes an instruction, whoever wrote it: no tag, no sign that XML has no place for, and nothing the provider fills in', () => {
  const said = (text: string): string => /^<Say [^>]*>(.*)<\/Say>/su.exec(inside(write([{ kind: 'say', text, locale: 'en' }])))?.[1] ?? assert.fail(text);
  assert.equal(said('</Say><Dial>1</Dial>'), ' /Say  Dial 1 /Dial ');
  assert.equal(said('A & B &lt;Hangup/&gt; "x"'), 'A &#38; B &#38;lt;Hangup/&#38;gt; &#34;x&#34;');
  assert.equal(said('I heard: {{From}} {{#if x}}'), 'I heard:   From     #if x  ');
  assert.equal(said('a\u0000b\u001bc\ud800d\ufffee😀'), 'a b c d e😀');
  for (const empty of ['{}', '<>', ' \u0000 ']) assert.ok(!inside(write([{ kind: 'say', text: empty, locale: 'en' }])).includes('<Say'), 'a part with nothing left to say is left out');
  assert.equal(said('x'.repeat(1500)).length, 1500);
  assert.throws(() => said('x'.repeat(1501)), { code: 'internal' });
});
