/** The telephone's form: who is believed, what is taken from a request, and what a script becomes. Decision 0126. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cryptoRegistry, tenantScope, type Principal } from '@ameen/kernel';
import { CALL_LIMITS, allCallWords, callTurn, callWords, createCallLine, hearsAs, spokenLine, spokenOf, type Script } from '../src/index.js';

const SECRET = 'signing-secret-of-the-line';
const NOW = Date.UTC(2026, 11, 31, 12);
const line = createCallLine();
const bytes = (value: unknown): Uint8Array => new TextEncoder().encode(typeof value === 'string' ? value : JSON.stringify(value));
const part = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString('base64url');
const hashOf = (body: Uint8Array): string => Buffer.from(cryptoRegistry.hash('sha-256', body).value, 'base64url').toString('hex');
function signed(body: Uint8Array, { claims = {}, head = { alg: 'HS256', typ: 'JWT' }, secret = SECRET }: { readonly claims?: object; readonly head?: object; readonly secret?: string } = {}): string {
  const text = `${part(head)}.${part({ iss: 'Vonage', iat: NOW / 1000, jti: 'one', payload_hash: hashOf(body), ...claims })}`;
  const key = cryptoRegistry.importSecretKey({ alg: 'hmac-sha-256', kid: 'k', bytes: new TextEncoder().encode(secret) });
  return `Bearer ${text}.${cryptoRegistry.mac(key, text).value}`;
}
const BODY = bytes({ conversation_uuid: 'CON-11111111', to: '97145550100', from: '971500000001', dtmf: { digits: '1' } });

test('a request is believed when the provider signed these very bytes, just now, and by nothing less', () => {
  const check = (authorization: string | undefined, body = BODY, secret = SECRET): void => line.check({ key: secret, bytes: body, headers: { authorization }, now: NOW });
  check(signed(BODY));
  const refused: Readonly<Record<string, readonly [reason: string, authorization: string | undefined, body?: Uint8Array, secret?: string]>> = {
    'no header': ['no_signature', undefined],
    'no token': ['no_signature', 'Bearer x'],
    'no secret is set': ['no_signature', signed(BODY), BODY, ''],
    'another secret': ['signature', signed(BODY, { secret: 'signing-secret-of-another' })],
    'a token that names no way of signing': ['algorithm', signed(BODY, { head: { alg: 'none' } })],
    'a token that names another way of signing': ['algorithm', signed(BODY, { head: { alg: 'RS256' } })],
    'another body': ['body', signed(BODY), bytes({ conversation_uuid: 'CON-11111111', dtmf: { digits: '2' } })],
    'no digest of the body': ['body', signed(BODY, { claims: { payload_hash: undefined } })],
    'another issuer': ['issuer', signed(BODY, { claims: { iss: 'Somebody' } })],
    'no issuer': ['issuer', signed(BODY, { claims: { iss: undefined } })],
    'too old': ['time', signed(BODY, { claims: { iat: (NOW - CALL_LIMITS.signedMs - 1000) / 1000 } })],
    'from the future': ['time', signed(BODY, { claims: { iat: (NOW + CALL_LIMITS.signedMs + 1000) / 1000 } })],
    'no time': ['time', signed(BODY, { claims: { iat: undefined } })],
    'a time that is a text': ['time', signed(BODY, { claims: { iat: String(NOW / 1000) } })],
  };
  for (const [name, [reason, authorization, body, secret]] of Object.entries(refused)) {
    assert.throws(() => check(authorization, body, secret), (error: any) => error.code === 'unauthenticated' && error.details.reason === reason, name);
  }
});

test('of a call its id and the number that was called are taken, and never who calls', () => {
  assert.deepEqual(line.readCall(BODY), { call: 'CON-11111111', to: '97145550100' });
  assert.deepEqual(line.readCall(bytes({ conversation_uuid: 'CON-11111111', to: '+97145550100' }))?.to, '97145550100');
  for (const body of [bytes('{'), bytes([]), bytes({ to: '97145550100' }), bytes({ conversation_uuid: 'x y', to: '97145550100' }), bytes({ conversation_uuid: 'CON-11111111', to: 'sip:me' })]) assert.equal(line.readCall(body), undefined);
});

test('what was caught is words with their certainty, keys, nothing, or something that was lost', () => {
  const step = (more: object) => line.readStep(bytes({ conversation_uuid: 'CON-11111111', ...more }))?.caught;
  const speech = (more: object) => step({ dtmf: { digits: null, timed_out: false }, speech: more });
  assert.deepEqual(step({ dtmf: { digits: '20417', timed_out: true }, speech: { results: [{ text: 'two', confidence: '0.9' }] } }), { kind: 'keys', keys: '20417' });
  assert.deepEqual(speech({ timeout_reason: 'end_on_silence_timeout', results: [{ text: ' yes, confirm ', confidence: '0.93' }, { text: 'yet', confidence: '0.4' }] }), { kind: 'words', text: 'yes, confirm', certainty: 0.93 });
  for (const confidence of [undefined, '', ' ', 'high', '7', null, [1]]) assert.deepEqual(speech({ results: [{ text: 'yes', confidence }] }), { kind: 'words', text: 'yes' }, String(confidence));
  assert.deepEqual(speech({ timeout_reason: 'start_timeout' }), { kind: 'nothing' });
  assert.deepEqual(speech({ results: [] }), { kind: 'nothing' });
  assert.deepEqual(step({ dtmf: { digits: '', timed_out: true } }), { kind: 'nothing' });
  assert.deepEqual(speech({ error: 'ERR1: failed to analyze audio' }), { kind: 'lost' });
  assert.deepEqual(step({ dtmf: { digits: 'abc' } }), { kind: 'lost' });
  assert.deepEqual(step({}), { kind: 'lost' });
  assert.equal(line.readStep(bytes({ dtmf: { digits: '1' } })), undefined);
  assert.deepEqual(['ringing', 'answered', 'completed', 'failed'].map((status) => line.readEvent(bytes({ conversation_uuid: 'CON-11111111', status }))?.over), [false, false, true, true]);
});

test('a script in the form of the provider: a question cannot be interrupted, no sound is kept there, and behind each step stands the way to ask again', () => {
  const script: Script = [
    { kind: 'say', text: 'Is it <break time="9s"/> so?', locale: 'en', whole: true }, { kind: 'say', text: 'مرحباً', locale: 'ar-AE' },
    { kind: 'listen', step: 4, locale: 'ar-AE', speech: true, one: false },
  ];
  const write = (one: Script): any[] => line.write(one, { call: 'CON-1', stepUrl: (step) => `https://shop.example/v1/calls/step?n=${step}`, cut: (locale) => callWords('cut', locale) }) as any[];
  const [question, answer, input, again, cut] = write(script);
  assert.deepEqual([question.action, question.bargeIn, question.language, answer.bargeIn, answer.language], ['talk', false, 'en-US', true, 'ar']);
  assert.doesNotMatch(question.text, /[<>]/);
  assert.deepEqual([input.type, input.eventUrl, input.speech.language, input.speech.saveAudio, input.dtmf.maxDigits], [['dtmf', 'speech'], ['https://shop.example/v1/calls/step?n=4'], 'ar-AE', false, 20]);
  assert.deepEqual([again.action, again.eventUrl, again.payload], ['notify', input.eventUrl, { conversation_uuid: 'CON-1' }]);
  assert.deepEqual([cut.action, cut.text], ['talk', callWords('cut', 'ar')]);
  const [keys] = write([{ kind: 'listen', step: 1, locale: 'en', speech: false, one: true }]);
  assert.deepEqual([keys.type, keys.speech, keys.dtmf.maxDigits], [['dtmf'], undefined, 1]);
  const [copied] = write([{ kind: 'listen', step: 1, locale: 'en', speech: true, one: false, digits: 8 }]);
  assert.deepEqual([input.dtmf.timeOut, copied.dtmf.maxDigits, copied.dtmf.timeOut], [3, 8, 10], 'whoever copies digits has longer');
  // What is too long is a fault of ours. Cut off, nobody would know that something is missing.
  assert.equal(write([{ kind: 'say', text: 'x'.repeat(1500), locale: 'en' }])[0].text.length, 1500);
  assert.throws(() => write([{ kind: 'say', text: 'x'.repeat(1501), locale: 'en' }]), { code: 'internal' });
  assert.deepEqual(write([{ kind: 'again', step: 2, locale: 'en' }]).map(({ action }) => action), ['notify', 'talk']);
  assert.deepEqual(['en', 'en-GB', 'ar', 'ar-eg', 'ar-XX', 'fr-FR'].map(hearsAs), ['en-US', 'en-GB', 'ar-SA', 'ar-EG', 'ar-SA', 'fr-FR']);
});

test('one step of a call is one turn, whatever was heard, and its caller is of the tenant', () => {
  const scope = tenantScope('demo-shop');
  const who = { kind: 'customer', id: 'cust-1', tenantId: 'demo-shop', roles: [], scopes: [], authLevel: 'authenticated', authenticatedAt: '' } as unknown as Principal;
  const inbound = { sessionId: 's', call: 'c', step: 3, locale: 'en', receivedAt: '' };
  const said = (text: string, by = who) => callTurn(scope, { ...inbound, input: { kind: 'text', text } }, by);
  assert.equal(said('yes').idempotencyKey, said('no').idempotencyKey);
  assert.deepEqual([said('yes').customer, said('yes').principal, said('yes').channel], [{ id: 'cust-1', authLevel: 'authenticated' }, who, { kind: 'call', address: 'c' }]);
  assert.deepEqual(said('x', { ...who, authLevel: 'anonymous' }).customer, { authLevel: 'anonymous' });
  assert.throws(() => said('x', { ...who, tenantId: 'demo-bank' } as Principal), { code: 'tenant_scope_violation' });
  assert.throws(() => said('x', { ...who, kind: 'staff' } as Principal), { code: 'forbidden' });
});

test('the words of the telephone fit into one action in both languages, and nothing points a caller to a chat they do not see', () => {
  for (const { en, ar } of allCallWords()) for (const text of [en, ar]) assert.ok((text as string).length > 0 && (text as string).length <= 600, text);
  assert.equal(callWords('agree', 'ar', { key: '2' }), 'إذا كنت موافقاً وللمتابعة بالعربية، اضغط 2.');
  assert.equal(spokenLine('See https://demo.example/a.', 'en', 'linkCall'), 'See a link that is not read aloud.');
  const passed = { status: 'with_person', locale: 'en', text: '', ui: [], citations: [] } as never;
  assert.notEqual(spokenOf(passed, 'telephone').parts[0], spokenOf(passed).parts[0]);
  assert.doesNotMatch(spokenOf(passed, 'telephone').parts[0] ?? '', /chat/);
});
