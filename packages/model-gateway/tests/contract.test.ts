/**
 * Provider contract tests: for each family, exactly what is sent for a call of the platform, and
 * what the platform makes of the answer. The pairs are in fixtures/, each with its origin: some
 * have the shape of the earlier in-house adapter, the others are written by hand from knowledge of
 * the documentation. None was recorded from a live service.
 */
import { ErrorCodes, type ErrorCode, type JsonObject, type ModelRequest, type ModelResponse, type ModelUsage } from '@ameen/kernel';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { loadGatewayConfig, type GatewayConfig } from '../src/index.js';
import { KEY, body, json, refuses, textIn, world, type Sent, type World } from './fakes.js';

interface Exchange {
  readonly sent: { readonly path: string; readonly headers: Record<string, string>; readonly body: JsonObject };
  readonly origin: string;
}
interface Case extends Exchange {
  readonly name: string;
  readonly request: string;
  readonly reply?: JsonObject;
  readonly stream?: readonly string[];
  readonly result: { readonly content: string; readonly toolCalls: readonly { name: string; arguments: JsonObject }[]; readonly structured?: unknown; readonly finishReason: string; readonly usage: ModelUsage };
}
interface Family {
  readonly provider: JsonObject & { readonly endpoint: string };
  readonly features?: JsonObject;
  readonly cases: readonly Case[];
  readonly embedding?: Exchange & { readonly texts: readonly string[]; readonly reply: JsonObject; readonly vectors: readonly (readonly number[])[] };
  readonly errorBody: JsonObject;
  readonly errors: readonly { readonly name: string; readonly status: number; readonly headers?: Record<string, string>; readonly code: ErrorCode; readonly reason: string; readonly sends: number }[];
  readonly filteredError?: { readonly status: number; readonly body: JsonObject };
}

const load = <T>(name: string): T => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8').replaceAll('{key}', KEY)) as T;
const REQUESTS = load<Record<string, ModelRequest>>('requests');

function configFor(family: Family): GatewayConfig {
  const route = { provider: 'p', model: 'example-model', tier: 't' };
  return loadGatewayConfig({
    providers: { p: family.provider },
    routes: [{ id: 'chat', ...route, ...(family.features ? { features: family.features } : {}) }, ...(family.embedding ? [{ id: 'embed', use: 'embedding', ...route }] : [])],
    tasks: { compose: ['t'], embed: ['t'] },
    limits: { attempts: 1 },
    defaults: { allowedRoutes: '*', budgets: 'unlimited' },
  });
}

function sentAsWritten(world: World, family: Family, expected: Exchange['sent']): void {
  assert.equal(world.net.sent.length, 1);
  const { url, init } = world.net.sent[0] as Sent;
  assert.equal(url, new URL(family.provider.endpoint).origin + expected.path);
  assert.equal(init.method, 'POST');
  assert.equal(init.redirect, 'manual');
  assert.deepEqual(init.headers, expected.headers);
  assert.deepEqual(JSON.parse(init.body as string), expected.body);
}

function resultAsWritten(response: ModelResponse, expected: Case['result']): void {
  const { route: _route, toolCalls, ...rest } = response;
  assert.deepEqual({ ...rest, toolCalls: toolCalls.map(({ name, arguments: args }) => ({ name, arguments: args })) }, expected);
  assert.equal(new Set(toolCalls.map((call) => call.id)).size, toolCalls.length);
}

for (const name of ['openai-compatible', 'azure-openai', 'anthropic', 'google']) {
  const family = load<Family>(name);

  for (const one of family.cases) {
    test(`${name}: ${one.name}`, async () => {
      assert.ok(one.origin.length > 0, 'a fixture says where it comes from');
      const request = REQUESTS[one.request] as ModelRequest;
      if (one.reply) {
        const w = world({ config: configFor(family), answer: () => json(one.reply) });
        const response = await w.ask(request);
        sentAsWritten(w, family, one.sent);
        return resultAsWritten(response, one.result);
      }
      // Wherever the network cuts the stream, the answer is the same.
      for (const size of [1, 7, 100_000]) {
        const w = world({ config: configFor(family), answer: () => body((one.stream ?? []).join(''), size) });
        const events = await w.read(request);
        sentAsWritten(w, family, one.sent);
        const last = events.at(-1);
        assert.ok(last?.kind === 'done');
        resultAsWritten(last.response, one.result);
        assert.equal(textIn(events), one.result.content);
        assert.deepEqual(events.flatMap((event) => (event.kind === 'tool_call' ? [event.toolCall] : [])), last.response.toolCalls);
      }
    });
  }

  for (const failure of family.errors) {
    test(`${name}: status ${failure.status}, ${failure.name}`, async () => {
      const w = world({ config: configFor(family), answer: () => json(family.errorBody, failure.status, failure.headers) });
      const error = await refuses(w.ask(), failure.code, failure.reason);
      assert.equal(w.net.sent.length, failure.sends);
      assert.equal(error.details?.['retryAfterMs'], failure.headers ? 7000 : undefined);
      assert.doesNotMatch(JSON.stringify([error.message, error.details, w.usage(), w.ledger.entries]), /the prompt was/);
    });
  }

  test(`${name}: a stream that ends early is no answer`, async () => {
    const whole = family.cases.find((one) => one.name === 'tools stream')?.stream ?? [];
    // The event that says the answer is over. Cut anywhere before its end, there is no answer.
    const last = whole.findIndex((event) => /"finish_reason":"|"message_stop"|"finishReason"/.test(event));
    assert.ok(last > 0);
    for (let parts = 0; parts <= last; parts += 1) {
      const w = world({ config: configFor(family), answer: () => body(whole.slice(0, parts).join('') + (whole[parts] ?? '').slice(0, -4)) });
      await refuses(w.read(REQUESTS['tools']), ErrorCodes.UNAVAILABLE, 'model_output_invalid');
    }
  });

  if (family.embedding) {
    const { texts, sent, reply, vectors } = family.embedding;
    test(`${name}: embeddings`, async () => {
      const w = world({ config: configFor(family), answer: () => json(reply) });
      const response = await w.as((scope) => w.gateway.model.embed(scope, { texts }));
      sentAsWritten(w, family, sent);
      assert.deepEqual(response.vectors, vectors);
    });
  }

  if (family.filteredError) {
    const { status, body: answer } = family.filteredError;
    test(`${name}: a request the content filter declines`, async () => {
      const w = world({ config: configFor(family), answer: () => json(answer, status) });
      assert.equal((await w.ask()).finishReason, 'filtered');
    });
  }
}

test('a schema that the provider does not enforce is asked for in the instructions, and checked', async () => {
  const family = { ...load<Family>('openai-compatible'), features: { schema: 'json' } };
  const request = REQUESTS['schema'] as ModelRequest;
  const good = world({ config: configFor(family), answer: () => json({ choices: [{ message: { content: '```json\n{"intent":"track","sure":true}\n```' }, finish_reason: 'stop' }] }) });
  assert.deepEqual((await good.ask(request)).structured, { intent: 'track', sure: true });
  const [sent] = good.net.bodies();
  assert.deepEqual(sent?.['response_format'], { type: 'json_object' });
  assert.match(JSON.stringify(sent?.['messages']), /JSON Schema.*track/);
  const bad = world({ config: configFor(family), answer: () => json({ choices: [{ message: { content: '{"intent":"other","sure":true}' }, finish_reason: 'stop' }] }) });
  await refuses(bad.ask(request), ErrorCodes.UNAVAILABLE, 'model_output_invalid');
});
