/** What the operator or a pack wrote reaches the model as it was written, whatever a customer is called and whatever a tool returns. */
import { ErrorCodes, type JsonObject, type JsonValue, type ModelRequest } from '@ameen/kernel';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chat, configOf, json, refuses, world, type World } from './fakes.js';
import { PII, assertNoPii } from './pii.js';

const SYSTEM = 'Never promise a refund. Offer the king room first. Contact us by email. The customer is always greeted. Do not refuse refunds. Never share data.';
const ROOMS: JsonValue = { rooms: [{ name: 'Deluxe King Room', rate: 500 }, { name: 'Standard Room', rate: 300 }], contact: 'email', owner: 'customer', nationality: 'US', sender: 'Never', city: 'Room' };
const PARAMETERS = { type: 'object', properties: { name: { type: 'string', description: 'Name of the room' }, kind: { enum: ['king', 'standard'] }, standard: { type: 'boolean' } }, required: ['name'] };
const OUTPUT = { type: 'object', properties: { room: { type: 'string', description: 'The king or the standard room' } } };
const QUESTION = 'Do you have a deluxe room with a king bed? Not the standard one.';
const asked = (changes: Partial<ModelRequest> = {}): Partial<ModelRequest> => ({
  system: SYSTEM,
  messages: [{ role: 'user', content: QUESTION }, { role: 'assistant', content: '', toolCalls: [{ id: 'a', name: 'rooms_list', arguments: { name: 'Deluxe' } }] }, { role: 'tool', toolCallId: 'a', name: 'rooms_list', content: ROOMS }],
  tools: [{ name: 'rooms_list', description: 'Lists every room with its name and nightly rate, king rooms first', parameters: PARAMETERS }],
  ...changes,
});
const messages = (w: World): JsonObject[] => w.net.bodies()[0]?.['messages'] as JsonObject[];
/** What stands before the note about placeholders. */
const systemIn = (w: World): string => (messages(w)[0]?.['content'] as string).split('\n\nSome values')[0] as string;
const toolIn = (w: World): unknown => ((w.net.bodies()[0]?.['tools'] as JsonObject[])[0] as JsonObject)['function'];

test('values of a catalogue are replaced where they stand, and change neither the instructions nor the question', async () => {
  const w = world({ answer: () => json(chat('{"room":"x"}')) });
  await w.ask(asked({ output: { name: 'room', schema: OUTPUT } }));
  assert.equal(systemIn(w), SYSTEM);
  assert.deepEqual(toolIn(w), asked().tools?.[0]);
  assert.match(w.net.wire(), new RegExp(JSON.stringify(JSON.stringify(OUTPUT)).slice(1, -1).replace(/[\\{}]/g, '\\$&')));
  assert.equal(messages(w)[1]?.['content'], QUESTION);
  assert.doesNotMatch(messages(w).at(-1)?.['content'] as string, /Deluxe|Standard|"US"|Never|customer/, 'in its own place a value is still replaced');
});

test('a customer cannot take a word out of the instructions by the name they choose', async () => {
  for (const name of ['Never Not Refuse', 'King Standard Room', 'Rooms List', 'Promise Always']) {
    const w = world();
    await w.ask(asked({ personalValues: [name], stop: ['King:', 'Never'] }));
    assert.equal(systemIn(w), SYSTEM, name);
    assert.deepEqual(toolIn(w), asked().tools?.[0], name);
    assert.deepEqual(w.net.bodies()[0]?.['stop'], ['King:', 'Never'], name);
  }
  // Nor by a name that a tool returns in a field that is one.
  const w = world();
  await w.ask(asked({ messages: [...(asked().messages ?? []).slice(0, 2), { role: 'tool', toolCallId: 'a', name: 'rooms_list', content: { fullName: 'Never Refuse', address: 'the king room' } }] }));
  assert.equal(systemIn(w), SYSTEM);
});

test('the customer\'s own name leaves nowhere: as a whole in the instructions, and in parts too in what customers and tools say', async () => {
  const answer = (): Response => json({ choices: [{ finish_reason: 'tool_calls', message: { content: 'For [ANON_PERSON_1]', tool_calls: [{ function: { name: 'rooms_list', arguments: '{"name":"[ANON_PERSON_1]"}' } }] } }] });
  const w = world({ answer });
  const response = await w.ask(asked({
    system: `${SYSTEM} You speak with ${PII.name}, ${PII.email}.`,
    messages: [
      { role: 'user', content: `I am ${PII.firstName}. ${PII.name.toUpperCase()}!` },
      { role: 'assistant', content: `Hello ${PII.firstName}`, toolCalls: [{ id: 'a', name: 'rooms_list', arguments: { note: `for ${PII.firstName}` } }] },
      { role: 'tool', toolCallId: 'a', name: 'rooms_list', content: { note: `Khalifa, ${PII.firstName}` } },
    ],
    personalValues: [PII.name],
  }));
  assertNoPii(w.net.wire());
  assert.doesNotMatch(w.net.wire(), /khalifa/i);
  assert.match(systemIn(w), /^Never promise .* You speak with \[ANON_PERSON_1\], \[ANON_EMAIL_1\]\.$/);
  assert.deepEqual([response.content, response.toolCalls[0]?.arguments], [`For ${PII.name}`, { name: PII.name }]);
});

test('what is learned from a field: names of people and addresses, declared fields as a whole, and long numbers', async () => {
  const say = async (field: string, value: JsonValue, text: string, tool: object = {}): Promise<string> => {
    const w = world();
    const base = asked();
    await w.ask({ ...base, messages: [{ role: 'user', content: text }, ...(base.messages ?? []).slice(1, 2), { role: 'tool', toolCallId: 'a', name: 'rooms_list', content: { found: { [field]: value } } }], tools: [{ ...(base.tools?.[0] as NonNullable<ModelRequest['tools']>[number]), ...tool }] });
    return messages(w)[1]?.['content'] as string;
  };
  for (const field of ['fullName', 'first_name', 'LastName', 'surname', 'givenname', 'familyName']) assert.equal(await say(field, 'Omar Haddad', 'omar is here'), '[ANON_PERSON_1] is here', field);
  for (const field of ['name', 'contact', 'owner', 'sender', 'holder', 'nationality', 'city']) assert.equal(await say(field, 'Omar Haddad', 'Omar Haddad'), 'Omar Haddad', field);
  assert.equal(await say('address', '14 Palm Crescent', 'to 14 palm crescent, not Palm'), 'to [ANON_ADDRESS_1], not Palm');
  assert.equal(await say('address', { area: 'Palm Quarter' }, 'Palm Quarter'), 'Palm Quarter', 'a part of one is not learned');
  assert.equal(await say('passportNo', '12-34-56', 'it is 12-34-56'), 'it is [ANON_ID_1]');
  const declared = { personalFields: ['pet', 'owner'] };
  assert.equal(await say('pet', 'Rex Junior', 'Rex Junior, so Rex', declared), '[ANON_PERSON_1], so Rex');
  assert.equal(await say('owner', { nick: 'Omar Haddad' }, 'Omar Haddad', declared), '[ANON_PERSON_1]');
});

test('a personal value of one or two characters is refused; an empty one says nothing', async () => {
  for (const value of ['A', ' a ', '\u0645', '\u200bA', 'us', ' Of ', '\u0645\u0646']) {
    const w = world();
    await refuses(w.ask({ personalValues: [value] }), ErrorCodes.VALIDATION_FAILED, 'personal_value_too_short');
    await refuses(w.as((scope) => w.gateway.model.embed(scope, { texts: ['a'], personalValues: [value] })), ErrorCodes.VALIDATION_FAILED, 'personal_value_too_short');
    assert.equal(w.net.sent.length, 0);
  }
  // In a script that writes a syllable or a word with one sign, two are a whole name.
  const short = world();
  await short.ask({ messages: [{ role: 'user', content: '\u6211\u662f\u674e\u660e' }], personalValues: ['\u674e\u660e'] });
  assert.equal(messages(short).at(-1)?.['content'], '\u6211\u662f[ANON_PERSON_1]');
  const w = world();
  await w.ask({ messages: [{ role: 'user', content: 'Al, al k, Omar' }], personalValues: ['', ' ', 'Omar Al K'] });
  assert.equal(messages(w).at(-1)?.['content'], 'Al, al k, [ANON_PERSON_1]', 'a word of a name counts from three characters');
});

test('JSON in a text that is nested deeper than a structure may be is plain text, and never an error', async () => {
  for (const depth of [65, 3000, 100_000]) {
    for (const text of [`${'['.repeat(depth)}${']'.repeat(depth)}`, `${'{"a":'.repeat(depth)}"${PII.email}"${'}'.repeat(depth)}`]) {
      const w = world({ config: configOf({ limits: { attempts: 1, maxRequestBytes: 4_000_000 } }) });
      await w.ask(asked({ messages: [...(asked().messages ?? []).slice(0, 2), { role: 'tool', toolCallId: 'a', name: 'rooms_list', content: { note: text } }] }));
      assertNoPii(w.net.wire());
    }
  }
  // As deep as a structure may be, it is read as one.
  const w = world();
  await w.ask(asked({ messages: [...(asked().messages ?? []).slice(0, 2), { role: 'tool', toolCallId: 'a', name: 'rooms_list', content: `${'['.repeat(63)}{"name":"${PII.name}"}${']'.repeat(63)}` }] }));
  assertNoPii(w.net.wire());
});

test('the last look lets pass the numbers of the schema and no others', async () => {
  // A keyword is not replaced, so what it holds gets as far as the last look.
  const parameters = (keyword: string): JsonObject => ({ type: 'object', [keyword]: true, properties: { n: { type: 'integer', maximum: 2147483647 } } });
  const w = world();
  await refuses(w.ask({ tools: [{ name: 't', description: '', parameters: parameters('2147483646') }] }), ErrorCodes.FORBIDDEN, 'personal_data_in_request');
  await refuses(w.ask({ tools: [{ name: 't', description: '', parameters: parameters(PII.digits) }] }), ErrorCodes.FORBIDDEN, 'personal_data_in_request');
  assert.equal(w.net.sent.length, 0);
  // The same digits cannot be told apart there. A customer's number was replaced before, whatever the schema holds.
  await w.ask({ messages: [{ role: 'user', content: 'I am 2147483647' }], tools: [{ name: 't', description: '', parameters: parameters('2147483647') }] });
  assert.equal(messages(w).at(-1)?.['content'], 'I am [ANON_NUMBER_1]');
});

test('numbers in JSON with a fraction stay, in a structure and in a text; those without are searched', async () => {
  const w = world();
  await w.ask(asked({ messages: [...(asked().messages ?? []).slice(0, 2), { role: 'tool', toolCallId: 'a', name: 'rooms_list', content: { a: 123456789.5, b: 0.30000000000000004, c: '{"d":123456789.25,"e":9.71501234567e11,"f":971501234567}', g: 971501234567 } }] }));
  assert.equal(messages(w).at(-1)?.['content'], '{"a":123456789.5,"b":0.30000000000000004,"c":"{\\"d\\":123456789.25,\\"e\\":\\"[ANON_NUMBER_1]\\",\\"f\\":\\"[ANON_NUMBER_1]\\"}","g":"[ANON_NUMBER_1]"}');
});

test('a whole number in JSON is judged by its value, however it is written, and a card is found in every number', async () => {
  const sent = async (note: string, more: JsonObject = {}, tool: object = {}): Promise<JsonObject> => {
    const w = world();
    const base = asked();
    await w.ask({ ...base, messages: [...(base.messages ?? []).slice(0, 2), { role: 'tool', toolCallId: 'a', name: 'rooms_list', content: { note, ...more } }], tools: [{ ...(base.tools?.[0] as NonNullable<ModelRequest['tools']>[number]), ...tool }] });
    return JSON.parse(messages(w).at(-1)?.['content'] as string) as JsonObject;
  };
  assert.deepEqual(await sent('{"n":4111111111111111.0,"e":4111111111111111e0,"p":971501234567.0}'), { note: '{"n":"[ANON_NUMBER_1]","e":"[ANON_NUMBER_1]","p":"[ANON_NUMBER_2]"}' });
  for (const token of ['9.71501234567e11', '4.111111111111111E+15', '-4111111111111111.000', '97150123456700e-2', '41111111.11111111', '4111111111111111.5', '1e999']) assert.equal((await sent(`[${token}]`))['note'], '["[ANON_NUMBER_1]"]', token);
  for (const token of ['971501234567.5', '9.715012345675e11', '0.30000000000000004', '1.5', '1.0', '1e3', '250000.0000000', '0e99', '1e-9']) assert.equal((await sent(`[${token}]`))['note'], `[${token}]`, token);
  // Declared plain, too; and in a structure.
  const plain = await sent('x', { held: { a: -4111111111111111, b: 41111111.11111111, c: 971501234567, d: '{"a":4111111111111111.0,"c":971501234567.0}' } }, { plainFields: ['held'] });
  assert.deepEqual(plain['held'], { a: '[ANON_NUMBER_1]', b: '[ANON_NUMBER_2]', c: 971501234567, d: '{"a":"[ANON_NUMBER_3]","c":971501234567.0}' });
  // Put back as the number it was.
  const back = world({ answer: () => json({ choices: [{ finish_reason: 'tool_calls', message: { content: '', tool_calls: [{ function: { name: 'rooms_list', arguments: '{"n":"[ANON_NUMBER_1]"}' } }] } }] }) });
  const answer = await back.ask(asked({ messages: [...(asked().messages ?? []).slice(0, 2), { role: 'tool', toolCallId: 'a', name: 'rooms_list', content: '{"n":971501234567.0}' }] }));
  assert.deepEqual(answer.toolCalls[0]?.arguments, { n: 971501234567 });
});

test('one large result gives way while it is read, as a structure and as a text', async () => {
  const rows = Object.fromEntries(Array.from({ length: 4000 }, (_, i) => [`field${'abcdefghij'.repeat(3)}x${i}`, 'word']));
  for (const content of [rows, JSON.stringify(rows)]) {
    let ways = 0;
    const w = world({ giveWay: async () => void (ways += 1) });
    await w.ask(asked({ messages: [...(asked().messages ?? []).slice(0, 2), { role: 'tool', toolCallId: 'a', name: 'rooms_list', content }] }));
    assert.ok(ways >= 8, String(ways));
  }
});
