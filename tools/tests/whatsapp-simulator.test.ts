/** The stand-in of the provider refuses what the provider's pages say it refuses, so that a test with it means something. Decision 0124. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createWhatsAppSimulator } from '../lib/whatsapp-simulator.mjs';

const text = (body: unknown = 'x'): object => ({ type: 'text', text: { body } });
const inner = (type: string, action: object, body = 'x'): object => ({ type: 'interactive', interactive: { type, body: { text: body }, action } });
const button = (id = 'b', title = 'B'): object => ({ type: 'reply', reply: { id, title } });
const buttons = (...all: object[]): object => inner('button', { buttons: all });
const row = (id = 'r', more: object = {}): object => ({ id, title: 'R', ...more });
const list = (sections: object[], more: object = {}): object => inner('list', { button: 'Choose', sections, ...more });
const link = (parameters: object, more: object = {}): object => inner('cta_url', { name: 'cta_url', parameters: { display_text: 'Open', url: 'https://a.example/x', ...parameters }, ...more });
const many = (count: number, make: (n: string) => object): object[] => Array.from({ length: count }, (_, n) => make(String(n)));

test('the simulator takes what is within the limits of the provider, and refuses each thing that is over one, that is missing, or that is there twice', () => {
  const simulator = createWhatsAppSimulator({ appSecret: 's', accessToken: 't', numberId: '1', deliver: async () => ({ status: 200 }), statuses: false });
  simulator.phone('971500000001').lastWroteAt = Date.now();
  const statusOf = (content: object, more: object = {}): number | string => {
    const answer = simulator.answer({ method: 'POST', url: '/v26.0/1/messages', headers: { authorization: 'Bearer t' }, body: JSON.stringify({ messaging_product: 'whatsapp', recipient_type: 'individual', to: '971500000001', ...content, ...more }) });
    return answer === 'cut' ? answer : answer.status;
  };
  const long = (length: number): string => 'x'.repeat(length);
  for (const good of [
    text(long(4096)), buttons(button(long(256), long(20)), button('c', 'C'), button('d', 'D')), inner('button', { buttons: [button()] }, long(1024)),
    list([{ title: long(24), rows: many(10, (n) => row(n + long(199), { title: long(24), description: long(72) })) }]), inner('list', { button: long(20), sections: many(10, (n) => ({ title: n, rows: [row(n)] })) }, long(4096)),
    link({ display_text: long(20) }), inner('cta_url', { name: 'cta_url', parameters: { display_text: 'x', url: 'http://a.example/' } }, long(1024)),
  ]) assert.equal(statusOf(good), 200, JSON.stringify(good).slice(0, 200));
  for (const [why, bad] of Object.entries({
    'no text': text(''), 'white space': text(' '), 'long text': text(long(4097)), 'no words': text(1),
    'no buttons': buttons(), 'four buttons': buttons(...many(4, (n) => button(n, n))), 'long button': buttons(button('b', long(21))), 'no title': buttons(button('b', '')), 'long id': buttons(button(long(257))), 'one title twice': buttons(button('a'), button('b')), 'one id twice': buttons(button('a', 'A'), button('a', 'B')), 'long words over buttons': inner('button', { buttons: [button()] }, long(1025)),
    'no section': list([]), 'a section without a title': list([{ rows: [row()] }]), 'an empty title': list([{ title: '', rows: [row()] }]), 'a long title': list([{ title: long(25), rows: [row()] }]), 'a section without rows': list([{ title: 'S', rows: [] }]), 'eleven rows': list([{ title: 'S', rows: many(11, (n) => row(n)) }]), 'eleven rows in two': list([{ title: 'S', rows: many(6, (n) => row(n)) }, { title: 'T', rows: many(5, (n) => row(`t${n}`)) }]),
    'a long row': list([{ title: 'S', rows: [row('r', { title: long(25) })] }]), 'a long description': list([{ title: 'S', rows: [row('r', { description: long(73) })] }]), 'a long row id': list([{ title: 'S', rows: [row(long(201))] }]), 'one row twice': list([{ title: 'S', rows: [row(), row()] }]), 'no button': list([{ title: 'S', rows: [row()] }], { button: '' }), 'a long button': list([{ title: 'S', rows: [row()] }], { button: long(21) }), 'long words over a list': inner('list', { button: 'x', sections: [{ title: 'S', rows: [row()] }] }, long(4097)),
    'no address': link({ url: '' }), 'no web address': link({ url: 'javascript:alert(1)' }), 'a long label': link({ display_text: long(21) }), 'no label': link({ display_text: '' }), 'another name': link({}, { name: 'x' }), 'long words over a link': inner('cta_url', { name: 'cta_url', parameters: { display_text: 'x', url: 'https://a.example' } }, long(1025)),
    'something else': { type: 'image' },
  })) assert.equal(statusOf(bad), 400, why);
  for (const more of [{ to: undefined }, { messaging_product: undefined }, { recipient_type: 'group' }, { biz_opaque_callback_data: long(513) }]) assert.equal(statusOf(text(), more), 400, JSON.stringify(more).slice(0, 80));
});
