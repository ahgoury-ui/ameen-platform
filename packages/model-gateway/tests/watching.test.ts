/** What the gateway tells telemetry: one span for a route however often it was tried, tokens only as a provider counted them, and what became of every call. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ErrorCodes } from '@ameen/kernel';
import { body, chat, configOf, events, json, refuses, world, type World } from './fakes.js';
import { listener, type ToldAll } from './told.js';

const USAGE = /^gen_ai\.client\..*tokens$/;
type Options = NonNullable<Parameters<typeof world>[0]>;
const watched = (options: Options): { readonly w: World; readonly told: ToldAll } => {
  const told = listener();
  return { w: world({ ...options, telemetry: told.port }), told };
};
const figures = ({ figures: all }: ToldAll, name: string) => all.filter((one) => one.name === name);
const calls = (told: ToldAll) => figures(told, 'ameen.model.calls').map(({ value, attributes }) => [value, attributes['ameen.model.outcome'], attributes['ameen.model.cached'], attributes['gen_ai.request.model'], attributes['ameen.model.fallback']]);
const LARGE = { 'gen_ai.operation.name': 'chat', 'gen_ai.request.model': 'large-model', 'gen_ai.provider.name': 'openai_compatible' };

test('without a count of the provider nothing is said to be used: the most it can have been has a metric of its own', async () => {
  const { w, told } = watched({ answer: () => json({ ...chat('Hi'), usage: undefined }) });
  const { usage } = await w.ask();
  assert.deepEqual(figures(told, 'ameen.model.estimated_tokens').map(({ value, attributes }) => [value, attributes]), [[usage.inputTokens + usage.outputTokens, LARGE]]);
  assert.deepEqual(told.figures.filter(({ name }) => USAGE.test(name)), []);
  assert.deepEqual(figures(told, 'ameen.model.cost').map(({ attributes }) => attributes['ameen.model.estimated']), [true]);
  const [span] = told.spans;
  assert.equal(span?.attributes['ameen.model.estimated'], true);
  assert.deepEqual(Object.keys(span?.attributes ?? {}).filter((name) => name.startsWith('gen_ai.usage')), []);
});

test('with one, that is what is counted, and nothing is estimated; what the provider had kept is a part of it', async () => {
  const { w, told } = watched({ answer: () => json({ ...chat('Hi'), usage: { prompt_tokens: 100, completion_tokens: 5, prompt_tokens_details: { cached_tokens: 60 } } }) });
  await w.ask();
  const text = { ...LARGE, 'gen_ai.token.modality': 'text' };
  assert.deepEqual(told.figures.filter(({ name }) => USAGE.test(name)), [
    { name: 'gen_ai.client.inference.usage.input_tokens', value: 100, attributes: text },
    { name: 'gen_ai.client.inference.usage.output_tokens', value: 5, attributes: text },
    { name: 'gen_ai.client.inference.usage.cache_read.input_tokens', value: 60, attributes: text },
  ]);
  assert.deepEqual(figures(told, 'ameen.model.estimated_tokens'), []);
  const about = told.spans[0]?.attributes ?? {};
  assert.deepEqual(['input_tokens', 'output_tokens', 'cache_read.input_tokens'].map((name) => about[`gen_ai.usage.${name}`]), [100, 5, 60]);
  assert.equal(about['ameen.model.estimated'], false);
});

test('attempts on one route are one span that says how many there were; the next route has its own', async () => {
  const config = configOf({ limits: { attempts: 3, backoffMs: 100, maxBackoffMs: 4000 } });
  const again = watched({ config, answer: (_sent, index) => (index < 2 ? json({}, 503) : json(chat('ok'))) });
  await again.w.ask();
  assert.deepEqual(again.told.spans.map(({ name, attributes, errors, ended }) => [name, attributes['ameen.model.route'], attributes['ameen.model.attempts'], errors, ended]), [['chat', 'large', 3, [], 1]]);
  const over = watched({ config, answer: (_sent, index) => (index < 3 ? json({}, 503) : json(chat('ok'))) });
  await over.w.ask();
  assert.deepEqual(over.told.spans.map(({ attributes, errors, ended }) => [attributes['ameen.model.route'], attributes['ameen.model.attempts'], attributes['ameen.model.fallback'], errors, ended]), [['large', 3, false, ['provider_unavailable'], 1], ['small', 1, true, [], 1]]);
  assert.deepEqual(calls(over.told), [[1, 'served', false, 'small-model', true]], 'and all of it is one call');
});

test('a call that its caller let go of was abandoned, and did not fail', async () => {
  const { w, told } = watched({ answer: () => body(events(['one ', 'two ', 'three'])) });
  await w.as(async (scope) => {
    for await (const part of w.gateway.model.stream(scope, { task: 'compose', messages: [{ role: 'user', content: 'Hello' }] })) if (part.kind === 'text_delta') break;
  });
  assert.deepEqual(told.spans.map(({ errors, ended }) => [errors, ended]), [[[], 1]]);
  await refuses(w.ask({ signal: AbortSignal.abort() }), ErrorCodes.TIMEOUT, 'aborted');
  assert.deepEqual(calls(told).map(([, outcome, , model]) => [outcome, model]), [['abandoned', 'large-model'], ['abandoned', 'large-model']]);
  assert.ok(figures(told, 'ameen.model.calls').every(({ attributes }) => attributes['error.type'] === undefined));
  const failed = watched({ answer: () => json({}, 400) });
  await assert.rejects(failed.w.ask());
  assert.deepEqual(calls(failed.told).map(([, outcome]) => outcome), ['failed']);
});

test('an answer from the cache is a call and no span, and says that no model was asked', async () => {
  const config = configOf({ tasks: { compose: ['large'], classify: ['large'] }, cache: { ttlMs: 60_000, tasks: ['compose'] }, defaults: { allowedRoutes: '*', budgets: 'unlimited', cache: true } });
  const { w, told } = watched({ config });
  await w.ask();
  const [spans, tokens] = [told.spans.length, told.figures.filter(({ name }) => USAGE.test(name)).length];
  await w.ask();
  assert.deepEqual(calls(told).map(([, outcome, cached]) => [outcome, cached]), [['served', false], ['served', true]]);
  assert.deepEqual([told.spans.length, told.figures.filter(({ name }) => USAGE.test(name)).length], [spans, tokens]);
});

test('embeddings have a span and a histogram of their own', async () => {
  const { w, told } = watched({ answer: () => json({ data: [{ index: 0, embedding: [1] }], usage: { prompt_tokens: 7 } }) });
  await w.as((scope) => w.gateway.model.embed(scope, { texts: ['a'] }));
  const model = { 'gen_ai.operation.name': 'embeddings', 'gen_ai.request.model': 'vector-model', 'gen_ai.provider.name': 'openai_compatible' };
  assert.deepEqual(told.spans.map(({ name, attributes, ended }) => [name, attributes['gen_ai.request.model'], attributes['gen_ai.usage.input_tokens'], ended]), [['embeddings', 'vector-model', 7, 1]]);
  assert.deepEqual(told.figures.filter(({ name }) => USAGE.test(name)), [{ name: 'gen_ai.client.embeddings.operation.input_tokens', value: 7, attributes: model }]);
});
