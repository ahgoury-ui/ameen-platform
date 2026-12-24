/** What an answer may hold, what each family is sent, and that no part of a call takes the process for itself. */
import { ErrorCodes, type JsonObject, type ModelMessage } from '@ameen/kernel';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { embedWork } from '../src/call/embed.js';
import { Breather } from '../src/common.js';
import { PII } from './pii.js';
import { body, chat, configOf, events, json, refuses, textIn, world } from './fakes.js';

const tools = [{ name: 'pay', description: '', parameters: { type: 'object' } }];
const calls = (count: number, args: unknown): JsonObject => ({ choices: [{ finish_reason: 'tool_calls', message: { content: '', tool_calls: Array.from({ length: count }, () => ({ function: { name: 'pay', arguments: args } })) as never } }] });

test('arguments of a tool call are a plain object, and there are at most 64 calls, streamed or not', async () => {
  for (const args of ['null', '[]', '1', '"x"', null, [1], 7]) await refuses(world({ answer: () => json(calls(1, args)) }).ask({ tools }), ErrorCodes.UNAVAILABLE, 'model_output_invalid');
  assert.deepEqual((await world({ answer: () => json(calls(1, '')) }).ask({ tools })).toolCalls[0]?.arguments, {});
  assert.equal((await world({ answer: () => json(calls(64, '{}')) }).ask({ tools })).toolCalls.length, 64);
  await refuses(world({ answer: () => json(calls(65, '{}')) }).ask({ tools }), ErrorCodes.UNAVAILABLE, 'model_output_invalid');
  const parts = Array.from({ length: 65 }, (_, index) => ({ index, function: { name: 'pay', arguments: '{}' } }));
  const stream = `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: parts }, finish_reason: 'tool_calls' }] })}\n\ndata: [DONE]\n\n`;
  await refuses(world({ answer: () => body(stream) }).read({ tools }), ErrorCodes.UNAVAILABLE, 'model_output_invalid');
  const deep = `${'{"a":'.repeat(20_000)}1${'}'.repeat(20_000)}`;
  await refuses(world({ answer: () => json(calls(1, deep)) }).ask({ tools }), ErrorCodes.UNAVAILABLE, 'model_output_invalid');
});

test('the size of an answer holds while values are put back, so a short answer cannot become a huge one', async () => {
  // One value is larger than the whole answer may be, one is not; written out, the values would take 4 GB and 40 MB.
  for (const size of [100_000, 1000]) await shortAnswer(`Khalifa${'x'.repeat(size)}`);
});

async function shortAnswer(value: string): Promise<void> {
  const messages: ModelMessage[] = [{ role: 'user', content: 'q' }, { role: 'assistant', content: '', toolCalls: [{ id: '1', name: 'pay', arguments: { address: value } }] }, { role: 'tool', toolCallId: '1', name: 'pay', content: 'ok' }];
  const answer = '[ANON_ADDRESS_1]'.repeat(40_000);
  const whole = await world({ answer: () => json(chat(answer)) }).ask({ messages });
  assert.deepEqual([whole.content.length, whole.finishReason], [65_536, 'length']);
  const list = await world({ answer: () => body(events([answer, answer])) }).read({ messages });
  assert.equal(textIn(list).length, 65_536);
  const args = JSON.stringify({ a: answer });
  await refuses(world({ answer: () => json(calls(1, args)) }).ask({ messages, tools }), ErrorCodes.UNAVAILABLE, 'model_output_invalid');
  const list4000 = JSON.stringify({ a: Array.from({ length: 4_000 }, () => '[ANON_ADDRESS_1]') });
  await refuses(world({ answer: () => json(calls(1, list4000)) }).ask({ messages, tools }), ErrorCodes.UNAVAILABLE, 'model_output_invalid');
  const many = JSON.stringify(Array.from({ length: 4_000 }, () => '[ANON_ADDRESS_1]'));
  await refuses(world({ answer: () => json(chat(many)) }).ask({ messages, output: { name: 'o', schema: { type: 'array' } } }), ErrorCodes.UNAVAILABLE, 'model_output_invalid');
}

const family = (kind: string, features?: JsonObject): ReturnType<typeof configOf> =>
  configOf({
    providers: { one: { kind, endpoint: 'https://one.example', credentialRef: 'none', ...(kind === 'azure-openai' || kind === 'anthropic' ? { apiVersion: '2026-10-21' } : {}) } },
    routes: [{ id: 'one', provider: 'one', model: 'm', tier: 'large', ...(features ? { features } : {}) }], tasks: { compose: ['large'] },
  });

test('no family is sent what it is known to refuse, and a route can say otherwise', async () => {
  const stops = (count: number): string[] => Array.from({ length: count }, (_, i) => `s${i}`);
  const went = async (kind: string, request: object, features?: JsonObject): Promise<JsonObject | string> => {
    const w = world({ config: family(kind, features), answer: () => json({}, 500) });
    const error = await w.ask(request).catch((caught: { details: JsonObject }) => caught);
    return w.net.bodies()[0] ?? String((error as { details: JsonObject }).details['reason']);
  };
  for (const [kind, most, limit] of [['openai-compatible', 2, 4], ['azure-openai', 2, 4], ['anthropic', 1, 4], ['google', 2, 5]] as const) {
    const sent = (await went(kind, { temperature: 2, stop: stops(limit) })) as JsonObject;
    assert.equal(((sent['generationConfig'] as JsonObject | undefined) ?? sent)['temperature'], most, kind);
    assert.equal(await went(kind, { stop: stops(limit + 1) }), 'no_capable_route', kind);
    assert.equal(await went(kind, { stop: ['x'] }, { maxStops: 0 }), 'no_capable_route', kind);
  }
  assert.equal(((await went('anthropic', { temperature: 1.5 }, { maxTemperature: 2 })) as JsonObject)['temperature'], 1.5);
  const both = { tools, output: { name: 'o', schema: { type: 'object' } } };
  assert.equal(await went('google', both), 'no_capable_route');
  assert.equal(typeof (await went('google', both, { outputWithTools: true })), 'object');
  for (const kind of ['openai-compatible', 'google']) {
    const text = JSON.stringify(await went(kind, { tools: [{ ...tools[0], name: '2fa' }, { ...tools[0], name: '-x' }] }));
    assert.match(text, /"t_2fa".*"t_-x"/, kind);
  }
  assert.throws(() => family('google', { maxTemperature: 3 }), /maxTemperature/);
});

test('embeddings: the last look stops a body that holds personal data, whatever built it', async () => {
  let looked = 0;
  const backend = {
    async *chat() { yield ''; throw new Error('not used'); },
    async embed(_model: string, _texts: readonly string[], context: { inspect(value: JsonObject): void }) {
      looked += 1;
      context.inspect({ input: [`call ${PII.phone}`] });
      return { vectors: [[1]] };
    },
  };
  const config = configOf();
  const route = config.routes[2] as (typeof config.routes)[number];
  const run = async (anonymise: boolean): Promise<unknown> => {
    const work = await embedWork({ request: { texts: ['a'] }, anonymise, config, backends: new Map([['near', backend as never]]), signal: new AbortController().signal, breather: new Breather(async () => undefined) });
    return (await work.attempt(route, {}).next()).value;
  };
  await refuses(run(true), ErrorCodes.FORBIDDEN, 'personal_data_in_request');
  assert.deepEqual(await run(false), [[1]]);
  assert.equal(looked, 2);
});

test('a large call gives way between its parts, a small one does not have to', async () => {
  let ways = 0;
  const w = world({ giveWay: async () => void (ways += 1) });
  await w.ask();
  assert.equal(ways, 0);
  await w.ask({ messages: Array.from({ length: 10 }, () => ({ role: 'user', content: 'word '.repeat(8000) }) as const) });
  assert.equal(ways, 10);
  await w.as((scope) => w.gateway.model.embed(scope, { texts: Array.from({ length: 5 }, () => 'word '.repeat(8000)) }).catch(() => undefined));
  assert.equal(ways, 15);
});
