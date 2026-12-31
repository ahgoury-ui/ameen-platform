/** WhatsApp, between the provider's form and the platform's: signatures, notices, buttons and lists. Decision 0124. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PlatformError, cryptoRegistry, tenantScope, type Principal, type TurnResponse, type UiPayload } from '@ameen/kernel';
import { LIMITS, allWords, answerChallenge, checkSignature, createWhatsAppChannel, outcomeOf, readButtonId, readNotice, wireBody, withChoices, type OutMessage, type Shown } from '../src/index.js';

const SECRET = 'app-secret-of-a-test';
const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);
const signed = (body: Uint8Array, secret = SECRET): string => `sha256=${Buffer.from(cryptoRegistry.mac(cryptoRegistry.importSecretKey({ alg: 'hmac-sha-256', kid: 'x', bytes: bytes(secret) }), body).value, 'base64url').toString('hex')}`;
const code = (wanted: string) => (error: unknown): boolean => error instanceof PlatformError && error.code === wanted;

test('a notice is believed only with the signature of its very bytes under the secret of the tenant', () => {
  // The published test case 1 of RFC 4231, so that the check is not only compared with itself.
  checkSignature(cryptoRegistry, '\u000b'.repeat(20), bytes('Hi There'), 'sha256=b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7');
  const body = bytes('{"object":"whatsapp_business_account"}');
  checkSignature(cryptoRegistry, SECRET, body, signed(body));
  const good = signed(body);
  for (const header of [undefined, '', good.slice(7), good.toUpperCase(), `${good}0`, good.replace('sha256', 'sha1'), signed(body, 'another-secret-of-a-test'), `sha256=${'0'.repeat(64)}`]) assert.throws(() => checkSignature(cryptoRegistry, SECRET, body, header), code('unauthenticated'), String(header));
  assert.throws(() => checkSignature(cryptoRegistry, SECRET, bytes('{"object":"whatsapp_business_account" }'), good), code('unauthenticated'));
  assert.throws(() => checkSignature(cryptoRegistry, '', body, signed(body)), code('unauthenticated'));
});

test('the challenge is given back only for the word of the tenant, and only when it is harmless', () => {
  const ask = (more: Record<string, string> = {}): string | undefined => answerChallenge(cryptoRegistry, 'the-word', new URLSearchParams({ 'hub.mode': 'subscribe', 'hub.verify_token': 'the-word', 'hub.challenge': '1158201444', ...more }));
  assert.equal(ask(), '1158201444');
  for (const more of [{ 'hub.verify_token': 'the-wor' }, { 'hub.verify_token': '' }, { 'hub.mode': 'unsubscribe' }, { 'hub.challenge': '<script>' }, { 'hub.challenge': '' }, { 'hub.challenge': 'x'.repeat(101) }]) assert.equal(ask(more), undefined, JSON.stringify(more));
  assert.equal(answerChallenge(cryptoRegistry, '', new URLSearchParams({ 'hub.mode': 'subscribe', 'hub.verify_token': '', 'hub.challenge': '1' })), undefined);
  assert.equal(answerChallenge(cryptoRegistry, 'the-word', new URLSearchParams('hub.mode=subscribe&hub.verify_token=no&hub.verify_token=the-word&hub.challenge=1')), undefined);
});

const notice = (value: object, field = 'messages'): Uint8Array => bytes(JSON.stringify({ object: 'whatsapp_business_account', entry: [{ id: '1', changes: [{ field, value: { messaging_product: 'whatsapp', metadata: { phone_number_id: '111' }, ...value } }] }] }));
const message = (more: object): object => ({ id: 'wamid.A', from: '971500000001', timestamp: '1798700000', ...more });

test('text, a press, what cannot be read, a sign and a changed number are told apart; the name somebody gives themselves is not taken', () => {
  const read = (more: object): unknown => readNotice(notice({ contacts: [{ profile: { name: 'A Name' }, wa_id: '971500000001' }], messages: [message(more)] })).parts[0]?.messages[0]?.content;
  assert.deepEqual(read({ type: 'text', text: { body: 'أين طلبي؟' } }), { kind: 'text', text: 'أين طلبي؟' });
  assert.deepEqual(read({ type: 'interactive', interactive: { type: 'button_reply', button_reply: { id: 'card1234.0', title: 'Confirm' } } }), { kind: 'press', buttonId: 'card1234.0' });
  assert.deepEqual(read({ type: 'interactive', interactive: { type: 'list_reply', list_reply: { id: 'card1234.7', title: 'x' } } }), { kind: 'press', buttonId: 'card1234.7' });
  for (const more of [{ type: 'image', image: { id: '9', caption: 'yes' } }, { type: 'audio' }, { type: 'location' }, { type: 'sticker' }, { type: 'unsupported' }, { type: 'something_new' }, {}, { type: 'text' }, { type: 'text', text: { body: ' ' } }]) assert.deepEqual(read(more), { kind: 'unreadable' }, JSON.stringify(more));
  assert.deepEqual(read({ type: 'reaction', reaction: { emoji: '👍' } }), { kind: 'mark' });
  assert.deepEqual(read({ type: 'system', system: { type: 'user_changed_number' } }), { kind: 'moved' });
  assert.deepEqual(read({ type: 'text', text: { body: 'x'.repeat(16_001) } }), { kind: 'too_long' });
  assert.ok(!JSON.stringify(readNotice(notice({ contacts: [{ profile: { name: 'A Name' } }], messages: [message({ type: 'text', text: { body: 'x' } })] }))).includes('A Name'));
});

test('a sender may have an id of the provider and no number; a message without id, time or sender is counted and not guessed', () => {
  const { parts, lost } = readNotice(notice({ messages: [{ id: 'wamid.B', from_user_id: 'AE.abc123', timestamp: '1798700000', type: 'text', text: { body: 'x' }, context: { id: 'wamid.Q' } }, message({ id: undefined }), message({ timestamp: 'now' }), { id: 'wamid.C', timestamp: '1' }, null] }));
  assert.deepEqual(parts[0]?.messages, [{ id: 'wamid.B', at: 1_798_700_000_000, from: { userId: 'AE.abc123' }, quotes: 'wamid.Q', content: { kind: 'text', text: 'x' } }]);
  assert.equal(lost, 4);
});

test('a status says which message it is about, by the reference that was given with it', () => {
  const status = (more: object): unknown => readNotice(notice({ statuses: [{ id: 'wamid.S', recipient_id: '971500000001', timestamp: '1798700000', ...more }] })).parts[0]?.deliveries[0];
  assert.deepEqual(status({ status: 'delivered', biz_opaque_callback_data: 'p.r' }), { id: 'wamid.S', state: 'delivered', at: 1_798_700_000_000, ref: 'p.r' });
  assert.deepEqual(status({ status: 'failed', errors: [{ code: 131047, title: 'x' }] }), { id: 'wamid.S', state: 'failed', at: 1_798_700_000_000, code: 131047 });
  assert.equal(status({ status: 'constructor' }), undefined);
});

test('a notice about something else is refused, and other fields of an account are left alone', () => {
  for (const text of ['{', '[]', 'null', '{"object":"page"}']) assert.throws(() => readNotice(bytes(text)), code('validation_failed'), text);
  assert.throws(() => readNotice(new Uint8Array([0xff, 0xfe])), code('validation_failed'));
  assert.deepEqual(readNotice(notice({}, 'account_update')), { parts: [], lost: 0 });
});

const response = (more: Partial<TurnResponse> = {}): TurnResponse => ({ tenantId: 'demo-shop', sessionId: 's', turnId: 't', status: 'answered', locale: 'en', text: 'Hello.', ui: [], citations: [], receiptIds: [], strategyLevel: 'L0', timings: { startedAt: '', finishedAt: '', durationMs: 0 }, ...more }) as TurnResponse;
const show = (more: Partial<TurnResponse>, before?: readonly string[]): Shown => createWhatsAppChannel().fromResponse(tenantScope('demo-shop'), response(more), before);
const card = (labels: readonly string[], text: string, more: Partial<UiPayload> = {}): UiPayload => ({ component: 'slot_select', version: 1, props: {}, fallbackText: text, actions: labels.map((label, index) => ({ id: `choice-${index}`, label, kind: 'reply', value: { slot: 'x', value: label } })), ...more });
const last = ({ messages }: Shown): OutMessage => messages.at(-1) as OutMessage;

test('an answer is said word for word, with its notice first and its sources behind it', () => {
  const shown = show({ text: 'It takes 3 days.', disclosure: { version: '1', locale: 'en', text: 'You talk to an automated assistant.', show: true }, citations: [{ id: '1', kind: 'knowledge', sourceId: 'k', title: 'Delivery', uri: 'https://www.example/delivery' }, { id: '2', kind: 'action_result', sourceId: 'r', title: 'inside' }] });
  assert.deepEqual(shown.messages, [{ kind: 'text', text: 'You talk to an automated assistant.\n\nIt takes 3 days.\n\nSources:\n- Delivery: https://www.example/delivery' }]);
  assert.equal(shown.card, undefined);
  assert.deepEqual(show({ text: '', status: 'with_person' }).messages, []);
});

test('up to three short choices are buttons, and each carries what its press on the web would', () => {
  const shown = show({ text: 'Cancel order DS-1 for AED 99.00?', ui: [{ component: 'confirmation', version: 1, props: {}, fallbackText: 'Cancel order', actions: [{ id: 'confirm', label: 'Confirm', kind: 'confirm', value: { question: 'q1' } }, { id: 'cancel', label: 'Cancel', kind: 'cancel', value: { question: 'q1' } }] }] });
  const message = last(shown);
  assert.ok(message.kind === 'buttons');
  assert.match(message.text, /Cancel order DS-1 for AED 99\.00\?/);
  assert.deepEqual(message.buttons.map(({ title }) => title), ['Confirm', 'Cancel']);
  const [yes] = message.buttons;
  assert.deepEqual(readButtonId(yes?.id ?? ''), { card: shown.card?.id, index: 0 });
  assert.equal(readButtonId(`${yes?.id}0`), undefined, 'a button has one name');
  assert.deepEqual(shown.card?.inputs, [{ kind: 'ui_action', actionId: 'confirm', value: { question: 'q1' } }, { kind: 'ui_action', actionId: 'cancel', value: { question: 'q1' } }]);
  assert.notEqual(show({ ui: [card(['A'], 'x')] }).card?.id, show({ ui: [card(['A'], 'x')] }).card?.id, 'the buttons of two answers have one id');
});

test('a confirmation without buttons of its own is answered with its token, and never shows it', () => {
  const shown = show({ locale: 'ar', confirmation: { token: 'secret.token', actionId: 'a', expiresAt: '', summary: { component: 'x', version: 1, props: {}, fallbackText: 'Pay AED 5' } } });
  assert.deepEqual(shown.card?.inputs, [{ kind: 'confirmation', token: 'secret.token', accepted: true }, { kind: 'confirmation', token: 'secret.token', accepted: false }]);
  assert.ok(!JSON.stringify(shown.messages).includes('secret.token'));
  assert.ok(JSON.stringify(shown.messages).includes('Pay AED 5'));
});

test('more choices are a list, more than ten are several lists of one question, and a long label stands whole', () => {
  const four = last(show({ text: 'Which one?', ui: [card(['A', 'B', 'C', 'D'], 'Which one?\n1. A\n2. B\n3. C\n4. D')] }));
  assert.ok(four.kind === 'list');
  assert.deepEqual([four.text, four.rows.map(({ title }) => title)], ['Which one?', ['A', 'B', 'C', 'D']]);
  const many = show({ text: 'Which one?', ui: [card(Array.from({ length: 23 }, (_, n) => `Choice ${n}`), 'Which one?')] });
  assert.deepEqual(many.messages.map((one) => (one.kind === 'list' ? one.rows.length : 0)), [10, 10, 3]);
  assert.equal(many.card?.inputs.length, 23);
  const [middle, long] = ['A label of more than twenty-four signs', `A label ${'that goes on and on '.repeat(6)}to its end`];
  const shown = show({ text: 'Which one?', ui: [card([middle, long], 'Which one?')] });
  const list = last(shown);
  assert.ok(list.kind === 'list');
  assert.deepEqual(list.rows.map(({ title, description }) => [title, description]), [['1', middle], ['2', undefined]]);
  assert.ok(list.text.includes(`2. ${long}`), 'the label was cut');
});

test('a choice without a name is given one by its place, and the section of a list has a title, in the language of the answer', () => {
  const [en, ar] = (['en', 'ar'] as const).map((locale) => withChoices('Which one?', ['A', ' ', 'C', ''].map((label) => ({ label, input: { kind: 'text', text: label } })), 'card12345678', locale).messages.at(-1));
  assert.ok(en?.kind === 'list' && ar?.kind === 'list');
  assert.deepEqual(en.rows.map(({ title }) => title), ['A', 'Choice 2', 'C', 'Choice 4']);
  assert.deepEqual(ar.rows.map(({ title }) => title), ['A', 'خيار 2', 'C', 'خيار 4']);
  const { interactive } = wireBody({ number: '1' }, en, 'p.r') as { readonly interactive: { readonly action: { readonly sections: readonly { readonly title: string }[] } } };
  assert.deepEqual(interactive.action.sections.map(({ title }) => title), ['Options']);
  for (const { section } of [en, ar]) assert.ok(section.length > 0 && section.length <= LIMITS.sectionTitle);
});

test('whatever a turn answers, no message is over a limit of the provider and no word of it is lost', () => {
  const pieces = ['Total: AED 1,250.00', 'See https://www.example/a', 'سعر الطلب ٥٠ درهم', 'word '.repeat(300)];
  for (let round = 0; round < 60; round += 1) {
    const text = Array.from({ length: round * 3 }, (_, n) => pieces[(n * 7 + round) % pieces.length]).join(round % 2 ? '\n' : ' ');
    const labels = Array.from({ length: round % 14 }, (_, n) => `L${n} ${'x'.repeat((round * n * 5) % 90)}`.trim());
    const shown = withChoices(text, labels.map((label) => ({ label, input: { kind: 'text', text: label } })), 'card12345678', 'en');
    for (const one of shown.messages) {
      const most = one.kind === 'buttons' ? LIMITS.buttonsText : LIMITS.text;
      assert.ok(one.text.length > 0 && one.text.length <= most);
      if (one.kind === 'buttons') assert.ok(one.buttons.length <= 3 && one.buttons.every(({ title }) => title.length <= 20));
      if (one.kind === 'list') assert.ok(one.rows.length <= 10 && one.rows.every(({ title, description }) => title.length <= 24 && (description ?? '').length <= 72));
    }
    const all = JSON.stringify(shown.messages.map((one) => (one.kind === 'list' ? [one.text, ...one.rows.flatMap(({ title, description }) => [title, description])] : one.kind === 'buttons' ? [one.text, ...one.buttons.map(({ title }) => title)] : one.text)));
    for (const label of labels) assert.ok(all.includes(label), `lost: ${label}`);
    const said = shown.messages.map(({ text: part }) => part).join('').replace(/\s/gu, '');
    assert.ok(said.includes(text.replace(/\s/gu, '')) || text.trim() === '');
  }
});

test('a request for a person can be left, and what waits for a sign-in is said', () => {
  const shown = show({ text: 'It waits.', handoff: { state: 'waiting', messages: [], signIn: 'A message waits until you sign in.', leave: { id: 'leave_case', label: 'I no longer need a person' } } });
  const message = last(shown);
  assert.ok(message.kind === 'list' && message.text.includes('until you sign in'));
  assert.deepEqual(shown.card?.inputs, [{ kind: 'ui_action', actionId: 'leave_case' }]);
});

test('a message goes to the number, or to the id where there is no number, with its reference', () => {
  assert.deepEqual(wireBody({ number: '971500000001' }, { kind: 'text', text: 'Hi' }, 'p.r'), { messaging_product: 'whatsapp', recipient_type: 'individual', to: '971500000001', biz_opaque_callback_data: 'p.r', type: 'text', text: { body: 'Hi', preview_url: false } });
  const body = wireBody({ userId: 'AE.x' }, { kind: 'link', text: 'T', label: 'L', url: 'https://a.example/' }, 'p.r');
  assert.equal(body['recipient'], 'AE.x');
  assert.ok(!Object.hasOwn(body, 'to'));
});

test('only an answer of the provider itself says what became of a message', () => {
  assert.deepEqual(outcomeOf(200, '{"messages":[{"id":"wamid.1"}]}'), { kind: 'taken', id: 'wamid.1' });
  for (const [status, body] of [[200, '{}'], [200, ''], [500, ''], [502, '<html>'], [500, '{"error":{}}'], [500, '{"error":{"code":131000}}'], [400, '{"error":{"code":1}}'], [200, '{"messages":[]}']] as const) assert.deepEqual(outcomeOf(status, body), { kind: 'unknown' }, `${status} ${body}`);
  assert.deepEqual(outcomeOf(400, '{"error":{"code":131056}}'), { kind: 'refused', code: 131056, again: true });
  assert.deepEqual(outcomeOf(400, '{"error":{"code":131047}}'), { kind: 'refused', code: 131047, again: false });
  assert.deepEqual(outcomeOf(401, '{"error":{"code":190}}'), { kind: 'refused', code: 190, again: false });
});

test('a message is one turn however often it comes, and only of a customer of this tenant', async () => {
  const channel = createWhatsAppChannel();
  const scope = tenantScope('demo-shop');
  const who = (more: Partial<Principal> = {}): Principal => ({ kind: 'customer', id: 'line:whatsapp:abc', tenantId: 'demo-shop' as never, authLevel: 'identified', roles: [], scopes: [], authenticatedAt: '2026-12-31T08:00:00.000Z', ...more });
  const inbound = { sessionId: 's', messageId: 'wamid.A', input: { kind: 'text', text: 'hello' }, locale: 'en', receivedAt: '2026-12-31T08:00:00.000Z', line: 'line:whatsapp:abc' } as const;
  const [one, again, other] = [await channel.toTurn(scope, inbound, who()), await channel.toTurn(scope, { ...inbound, receivedAt: '2026-12-31T08:00:09.000Z' }, who()), await channel.toTurn(scope, { ...inbound, messageId: 'wamid.B' }, who())];
  assert.equal(one.idempotencyKey, again.idempotencyKey);
  assert.notEqual(one.idempotencyKey, other.idempotencyKey);
  assert.ok(!one.idempotencyKey?.includes('wamid'));
  assert.deepEqual([one.customer, one.channel], [{ id: 'line:whatsapp:abc', authLevel: 'identified' }, { kind: 'whatsapp', address: 'line:whatsapp:abc' }]);
  // Whoever asks goes along whole, as on the web, with the labels of what they may read.
  const member = who({ id: 'cust-1', accessLabels: ['members'] });
  assert.deepEqual((await channel.toTurn(scope, inbound, member)).principal, member);
  await assert.rejects(channel.toTurn(scope, inbound, who({ tenantId: 'demo-bank' as never })), code('tenant_scope_violation'));
  await assert.rejects(channel.toTurn(scope, inbound, who({ kind: 'staff' })), code('forbidden'));
  assert.throws(() => channel.fromResponse(tenantScope('demo-bank'), response()), code('tenant_scope_violation'));
});

test('every sentence of the channel is there in both languages, and fits where it is shown', () => {
  const all = allWords();
  assert.equal(all.length % 2, 0);
  for (let at = 0; at < all.length; at += 2) {
    assert.doesNotMatch(all[at] as string, /[\u0600-\u06ff]/);
    assert.match(all[at + 1] as string, /[\u0600-\u06ff]/);
  }
});

test('the limits are those of the provider, written down a second time as they were read on 2026-12-31', () => {
  assert.deepEqual({ ...LIMITS }, {
    noticeBytes: 3_145_728, text: 4096, buttonsText: 1024, buttons: 3, buttonTitle: 20, listText: 4096, listButton: 20, rows: 10, sectionTitle: 24, rowTitle: 24, rowDescription: 72, linkText: 1024, linkLabel: 20, windowMs: 86_400_000, repeatedMs: 604_800_000,
  });
});
