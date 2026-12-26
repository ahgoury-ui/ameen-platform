/** What is personal because of where it stands: fields by their name, texts that hold JSON, tools that declare their fields, and values known from elsewhere in the call. */
import { ErrorCodes, type JsonObject, type JsonValue, type ModelRequest, type ModelToolDef } from '@ameen/kernel';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { personalKindOfField } from '../src/index.js';
import { ADMIN, configOf, json, refuses, world, chat, type World } from './fakes.js';

const NAME = 'Zubaida Khalifa';
const lookup: ModelToolDef = { name: 'lookup', description: 'Finds a customer', parameters: { type: 'object' } };
const withResult = (content: JsonValue, changes: Partial<ModelRequest> = {}): Partial<ModelRequest> => ({
  messages: [{ role: 'user', content: 'Who is it?' }, { role: 'assistant', content: '', toolCalls: [{ id: 'c1', name: 'lookup', arguments: {} }] }, { role: 'tool', toolCallId: 'c1', name: 'lookup', content }],
  tools: [lookup],
  ...changes,
});
/** The result as it left: in this format it is JSON text. */
const resultIn = (w: World): JsonValue => {
  const messages = w.net.bodies().at(-1)?.['messages'] as JsonObject[];
  return JSON.parse(messages.find((message) => message['role'] === 'tool')?.['content'] as string) as JsonValue;
};
const sent = async (content: JsonValue, changes: Partial<ModelRequest> = {}): Promise<JsonValue> => {
  const w = world();
  await w.ask(withResult(content, changes));
  return resultIn(w);
};

test('a field is personal when a word of its name says so, however it is written', async () => {
  const names = [
    'name', 'first', 'last', 'displayName', 'username', 'full_name', 'customerName', 'BENEFICIARY_NAME', 'recipient', 'owner', 'contact', 'اسم',
    'city', 'street', 'addressLine1', 'zip', 'postcode', 'postalCode', 'tel', 'msisdn', 'phoneNumbers', 'eMail', 'accountNo', 'birthday', 'dob',
    'passportNo', 'emiratesId', 'nationality', 'taxId', 'customer_number', 'beneficiaryname', 'homephonenumber', 'houseNumber', 'nextOfKin', 'signature', 'birthplace',
  ];
  for (const name of names) assert.doesNotMatch(JSON.stringify(await sent({ found: { [name]: 'Qwertz' } })), /Qwertz/, name);
  assert.doesNotMatch(JSON.stringify(await sent({ customer: { name: NAME }, holders: [{ first: 'Omar' }], addresses: ['Palm Crescent'] })), /Zubaida|Omar|Palm/);
});

test('a field about something else, or about a personal value without holding it, stays', async () => {
  const content = { productName: 'Gold', fileName: 'a.txt', status: 'open', accountType: 'savings', emailVerified: 'yes', lastLogin: 'monday', city_count: 3, orderId: 'A-17', account: { balance: 1200, currency: 'AED' }, contactable: true };
  assert.deepEqual(await sent(content), content);
  // Of an account, a card or an id only its number is personal.
  assert.match(JSON.stringify(await sent({ account: { number: '12-34', balance: 1200 } })), /^\{"account":\{"number":"\[ANON_ACCOUNT_1\]","balance":1200\}\}$/);
});

test('a tool result that is JSON text is read as JSON, and only what is replaced changes', async () => {
  const text = `{ "fullName" : "${NAME}", "rate":1.50,  "big":0.10, "note":"for ${NAME}", "rows":[{"last":"Khalifa"}], "id":12345678901234567890 }`;
  const w = world();
  await w.ask(withResult(text, { messages: [{ role: 'user', content: `Is Zubaida here?` }, ...(withResult(text).messages ?? []).slice(1)] }));
  assert.doesNotMatch(w.net.wire(), /Zubaida|Khalifa/, 'the value is known in the whole call');
  const [content] = (w.net.bodies()[0]?.['messages'] as JsonObject[]).filter((message) => message['role'] === 'tool').map((message) => message['content']);
  assert.match(content as string, /^\{ "fullName" : "\[ANON_PERSON_\d\]", "rate":1\.50, {2}"big":0\.10, "note":"for \[ANON_PERSON_\d\]", "rows":\[\{"last":"\[ANON_PERSON_\d\]"\}\], "id":"\[ANON_NUMBER_\d\]" \}$/);
  assert.equal(JSON.stringify(await sent('{"a":1e3,"b":1.5e12,"c":-0.0}')), '{"a":1000,"b":"[ANON_NUMBER_1]","c":0}');
  // A number too long for the runtime comes back with all its digits.
  const args = '{"id":"[ANON_NUMBER_1]"}';
  const long = world({ answer: () => json({ choices: [{ finish_reason: 'tool_calls', message: { content: '', tool_calls: [{ function: { name: 'lookup', arguments: args } }] } }] }) });
  assert.deepEqual((await long.ask(withResult('{"id":12345678901234567890}'))).toolCalls[0]?.arguments, { id: '12345678901234567890' });
  assert.deepEqual((await long.ask(withResult('{"id":123456789012}'))).toolCalls[0]?.arguments, { id: 123456789012 });
  // The same inside a structure, and a text that only begins like JSON.
  assert.doesNotMatch(JSON.stringify(await sent({ body: `[{"name":"${NAME}"}]` })), /Zubaida/);
  assert.deepEqual(await sent({ body: '{not json' }), { body: '{not json' });
});

test('operator, tenant and tool add fields; none of them takes away what another added', async () => {
  const defaults = { allowedRoutes: '*', budgets: 'unlimited', personalFields: ['badge', 'iban', 'beneficiary'] };
  const w = world({ config: configOf({ defaults }) });
  await w.as((scope) => w.gateway.settings.put(scope, { allowedRoutes: '*', budgets: 'unlimited', personalFields: ['room_ref'] }, { by: ADMIN, ifVersion: 0 }));
  const tool: ModelToolDef = { ...lookup, personalFields: ['seat'], plainFields: ['badge', 'RoomRef', 'name', 'balance'] };
  await w.ask(withResult({ badge: 'b-one', roomRef: 'r-one', Seat: 's-one', name: 'Gold plan', balance: 1234567890, other: 1234567890 }, { tools: [tool] }));
  assert.match(JSON.stringify(resultIn(w)), /^\{"badge":"\[ANON_\w+\]","roomRef":"\[ANON_\w+\]","Seat":"\[ANON_\w+\]","name":"Gold plan","balance":1234567890,"other":"\[ANON_NUMBER_1\]"\}$/);
  await w.ask(withResult({ iban: 'x-one', BENEFICIARY: 'x-two', beneficiaryName: 'x-three' }));
  assert.doesNotMatch(JSON.stringify(resultIn(w)), /x-/);
  // A plain field is still searched for what has the form of personal data.
  const plain = await sent({ name: 'write to a@b.example', balance: { card: 4111111111111111, at: 1766563200123, held: 4111111111111112 } }, { tools: [tool] });
  assert.match(JSON.stringify(plain), /\[ANON_EMAIL_1\]".*"card":"\[ANON_NUMBER_1\]","at":1766563200123,"held":4111111111111112/);
});

test('numbers and names in a schema do not refuse a call, and names that are personal are replaced alike and put back', async () => {
  const parameters = { type: 'object', properties: { amount: { type: 'integer', maximum: 2147483647, minimum: -2147483648 }, code: { enum: [100000001, 200000002] } } };
  const w = world();
  await w.ask({ tools: [{ ...lookup, parameters }] });
  assert.match(w.net.wire(), /2147483647/);
  // Where the schema is asked for in the instructions, its numbers are part of a text.
  const routes = [{ id: 'plain', provider: 'near', model: 'm', tier: 'large', features: { schema: 'json' } }];
  const asked = world({ config: configOf({ routes, tasks: { compose: ['large'] } }), answer: () => json(chat('{"n":7}')) });
  assert.deepEqual((await asked.ask({ output: { name: 'answer', schema: { type: 'object', properties: { n: { type: 'integer', maximum: 2147483647 } } } } })).structured, { n: 7 });
  // The same number in a message is customer data.
  await asked.ask({ messages: [{ role: 'user', content: 'call 2147483647' }], output: { name: 'answer', schema: { type: 'object', properties: { n: { maximum: 2147483647 } } } } });
  assert.doesNotMatch(JSON.stringify(asked.net.bodies()[1]?.['messages']), /call 2147483647/);
  const args = '{"ANON_PERSON_1":"x"}';
  const named = world({ answer: () => json({ choices: [{ finish_reason: 'tool_calls', message: { content: '', tool_calls: [{ function: { name: 'for_ANON_PERSON_1', arguments: args } }] } }] }) });
  const tools = [{ name: 'for Zubaida', description: '', parameters: { type: 'object', properties: { Zubaida: { type: 'string' } }, required: ['Zubaida'] } }];
  const response = await named.ask({ tools, personalValues: ['Zubaida'] });
  assert.doesNotMatch(named.net.wire(), /Zubaida/);
  assert.match(named.net.wire(), /\\"required\\":\[\\"ANON_PERSON_1\\"\]/);
  assert.deepEqual(response.toolCalls.map(({ name, arguments: given }) => [name, given]), [['for Zubaida', { Zubaida: 'x' }]]);
});

test('known values are met in any spelling of their letters, however long, and however many', async () => {
  const cases: [value: string, text: string][] = [
    ['José García', 'jose\u0301 garci\u0301a'], ["Sean O'Brien", 'SEAN O\u2019BRIEN'], ['Anna  Berg', 'anna\u00a0\nberg'], ['ＡＢＣ Holding', 'abc holding'], ['محمد', 'لمحمد'], ['ß Straße', 'ß straße'], ['L'.repeat(700), 'l'.repeat(700)],
  ];
  for (const [value, text] of cases) {
    const w = world();
    await w.ask({ messages: [{ role: 'user', content: `>${text}<` }], personalValues: [value] });
    assert.match(JSON.stringify(w.net.bodies()[0]?.['messages']), />(ل)?\[ANON_PERSON_1\]</, value.slice(0, 20));
  }
  // In Arabic a word such as "to" is written on the next one; an ending makes another word.
  const arabic = world();
  await arabic.ask({ messages: [{ role: 'user', content: '>قال علي وعليه لعلي وبعلي<' }], personalValues: ['علي'] });
  assert.match(JSON.stringify(arabic.net.bodies()[0]?.['messages']), />قال \[ANON_PERSON_1\] وعليه ل\[ANON_PERSON_1\] وب\[ANON_PERSON_1\]</);
  // Only as whole words, so that a short name does not cut others in pieces.
  const w = world();
  await w.ask({ messages: [{ role: 'user', content: 'Ann annexed Joann' }], personalValues: ['Ann'] });
  assert.match(w.net.wire(), /\[ANON_PERSON_1\] annexed Joann/);
});

test('a result that lists many people is sent; beyond the bound the refusal says why', async () => {
  const people = (count: number, extra = ''): JsonObject[] => Array.from({ length: count }, (_, i) => ({ fullName: `Given${i} Family${i}`, address: `${extra}Lane ${i} house` }));
  const w = world({ config: configOf({ limits: { attempts: 1, maxRequestBytes: 4_000_000 } }) });
  await w.ask(withResult(people(2000)));
  assert.doesNotMatch(w.net.wire(), /Given|Family|Lane/);
  await w.ask(withResult(people(500, 'a '.repeat(250))));
  await refuses(w.ask(withResult(people(500, 'a '.repeat(500)))), ErrorCodes.VALIDATION_FAILED, 'too_many_personal_values');
  await refuses(w.ask(withResult(people(8000))), ErrorCodes.VALIDATION_FAILED, 'too_many_personal_values');
  await refuses(w.ask({ personalValues: Array.from({ length: 20_001 }, (_, i) => `name${i}`) }), ErrorCodes.VALIDATION_FAILED, 'too_many_personal_values');
  assert.equal(w.net.sent.length, 2);
});

test('the rule about names can be asked for one name, for whoever classifies fields before there is a value', () => {
  assert.deepEqual(['customerEmail', 'phone', 'account_number', 'cardNumber', 'firstName', 'password', 'state', 'sku'].map(personalKindOfField), ['EMAIL', 'PHONE', 'ACCOUNT', 'CARD', 'PERSON', 'SECRET', undefined, undefined]);
});
