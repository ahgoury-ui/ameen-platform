/** Models of one family that take the same thing by another name, or not at all: said for the route, and sent so. */
import type { JsonObject } from '@ameen/kernel';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { configOf, json, world } from './fakes.js';

const configFor = (kind: string, features: JsonObject, provider: JsonObject = {}): ReturnType<typeof configOf> =>
  configOf({
    providers: { one: { kind, endpoint: 'https://one.example', credentialRef: 'none', ...(kind === 'azure-openai' || kind === 'anthropic' ? { apiVersion: '2026-10-21' } : {}), ...provider } },
    routes: [{ id: 'one', provider: 'one', model: 'm', tier: 'large', features }], tasks: { compose: ['large'] },
  });

async function sent(kind: string, features: JsonObject, provider?: JsonObject, request: object = {}): Promise<JsonObject> {
  const w = world({ config: configFor(kind, features, provider), answer: () => json({}, 500) });
  await w.ask({ maxOutputTokens: 50, temperature: 0, ...request }).catch(() => undefined);
  return w.net.bodies()[0] as JsonObject;
}

test('a model that takes only max_completion_tokens and no temperature is sent neither of the others', async () => {
  for (const [features, provider] of [[{ maxTokensField: 'max_completion_tokens' }, {}], [{}, { maxTokensField: 'max_completion_tokens' }]] as const) {
    const body = await sent('openai-compatible', { ...features, temperature: false }, provider);
    assert.equal(body['max_completion_tokens'], 50);
    assert.ok(!('max_tokens' in body) && !('temperature' in body));
  }
  const old = await sent('openai-compatible', { maxTokensField: 'max_tokens' }, { maxTokensField: 'max_completion_tokens' });
  assert.deepEqual([old['max_tokens'], 'max_completion_tokens' in old, old['temperature']], [50, false, 0]);
});

test('how much a model is to think is sent where its provider looks for it, and not at all when nothing is said', async () => {
  assert.equal((await sent('openai-compatible', { effort: 'none' }))['reasoning_effort'], 'none');
  const other = await sent('openai-compatible', { effort: 'low', effortField: 'reasoning.effort' });
  assert.deepEqual([other['reasoning'], 'reasoning_effort' in other], [{ effort: 'low' }, false]);
  assert.deepEqual((await sent('anthropic', { effort: 'low' }))['output_config'], { effort: 'low' });
  const schema = { type: 'object' };
  assert.deepEqual((await sent('anthropic', { effort: 'low' }, {}, { output: { name: 'o', schema } }))['output_config'], { effort: 'low', format: { type: 'json_schema', schema } });
  for (const kind of ['openai-compatible', 'anthropic']) for (const field of ['reasoning_effort', 'reasoning', 'output_config']) assert.ok(!(field in (await sent(kind, {}))), `${kind} ${field}`);
});

test('a setting that a family cannot be told is a mistake in the configuration', () => {
  for (const [kind, features] of [['google', { effort: 'low' }], ['anthropic', { maxTokensField: 'max_tokens' }], ['anthropic', { effortField: 'reasoning_effort' }]] as const) assert.throws(() => configFor(kind, features), /is not used by this kind of provider/);
  assert.throws(() => configFor('openai-compatible', { effort: 'very much' }), /effort/);
  const before = configFor('openai-compatible', {}).routes[0]?.features ?? {};
  assert.ok(!('effort' in before) && !('effortField' in before) && !('maxTokensField' in before), 'a route of before is another model for the gate');
});
