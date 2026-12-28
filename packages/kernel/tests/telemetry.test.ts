/** The closed list of what telemetry may say, and the promise that it never touches the work it measures. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ErrorCodes, PlatformError, TELEMETRY_ATTRIBUTES, TELEMETRY_METRICS, TELEMETRY_SPANS, createIdGenerator, errorTypeOf, safeTelemetry, systemClock, telemetryValue, type MetricRule, type SpanRule, type TelemetryPort, type TelemetrySpan } from '../src/index.js';

test('a value is kept only when it has the form its name asks for', () => {
  const id = createIdGenerator({ clock: systemClock }).next('turn');
  assert.equal(telemetryValue('id', id), id);
  for (const kept of ['demo-shop', 'orders.status', 'validation_failed', 'L2']) assert.equal(telemetryValue('word', kept), kept);
  for (const kept of ['claude-sonnet-4-5', 'org/model:latest']) assert.equal(telemetryValue('name', kept), kept);
  for (const form of ['word', 'name', 'id'] as const) {
    for (const lost of ['', 'my name is Sara', 'سارة', 'sara@example.com', '+971501234567', '0501234567', '4111 1111 1111 1111', '4111111111111111', 'a\nb', 'x'.repeat(300), 5, null, undefined, {}, ['a']]) assert.equal(telemetryValue(form, lost), undefined, `${form} ${String(lost)}`);
  }
  assert.deepEqual([telemetryValue('count', 3), telemetryValue('count', -1), telemetryValue('count', 1.5), telemetryValue('count', '3')], [3, undefined, undefined, undefined]);
  assert.deepEqual([telemetryValue('number', 0.5), telemetryValue('number', Infinity)], [0.5, undefined]);
  assert.deepEqual([telemetryValue('flag', false), telemetryValue('flag', 'false')], [false, undefined]);
  assert.deepEqual([telemetryValue(['a', 'b'], 'b'), telemetryValue(['a', 'b'], 'c')], ['b', undefined]);
});

test('no series is told apart by a turn, a conversation or a customer, and every name a rule uses is on the list', () => {
  const known = new Set(Object.keys(TELEMETRY_ATTRIBUTES));
  for (const [name, rule] of Object.entries<MetricRule>(TELEMETRY_METRICS)) {
    assert.equal(rule.kind === 'histogram', rule.buckets !== undefined, name);
    assert.deepEqual([...(rule.buckets ?? [])], [...new Set(rule.buckets ?? [])].sort((a, b) => a - b), name);
    for (const label of rule.labels) {
      assert.ok(known.has(label), `${name} ${label}`);
      assert.doesNotMatch(label, /turn\.id|session|conversation|customer|user|response\.id/, name);
      assert.notEqual(TELEMETRY_ATTRIBUTES[label], 'id', `${name} ${label}`);
    }
  }
  for (const [name, rule] of Object.entries<SpanRule>(TELEMETRY_SPANS)) {
    if (rule.of) assert.ok(known.has(rule.of), name);
    if (rule.duration) assert.equal(TELEMETRY_METRICS[rule.duration].kind, 'histogram', name);
  }
  for (const name of known) assert.doesNotMatch(name, /message|content|prompt|argument|address|query|user/, name);
});

test('an error is named by its reason or its code, and its text is never read', () => {
  const secret = 'call +971 50 123 4567';
  assert.equal(errorTypeOf(new PlatformError(ErrorCodes.UNAVAILABLE, secret, { details: { reason: 'no_route' } })), 'no_route');
  assert.equal(errorTypeOf(new PlatformError(ErrorCodes.UNAVAILABLE, secret, { details: { reason: secret } })), 'unavailable');
  for (const other of [new Error(secret), secret, undefined, null, { code: secret }]) assert.equal(errorTypeOf(other), 'internal');
});

const broken = (): never => {
  throw new Error('the adapter broke');
};
const brokenSpan: TelemetrySpan = { setAttributes: broken, recordError: broken, end: broken };
const adapters: Record<string, TelemetryPort | undefined> = {
  missing: undefined,
  empty: {} as TelemetryPort,
  'throws at once': { span: broken, start: broken, counter: broken, histogram: broken, gauge: broken, log: broken },
  'gives broken spans': { span: (_n, _a, fn) => fn(brokenSpan), start: () => brokenSpan, counter: broken, histogram: broken, gauge: broken, log: broken },
  'fails after the work': { span: async (_n, _a, fn) => (await fn(brokenSpan), broken()), start: () => brokenSpan, counter: broken, histogram: broken, gauge: broken, log: broken },
  'runs it twice': { span: async (_n, _a, fn) => (await fn(brokenSpan), fn(brokenSpan)), start: () => brokenSpan, counter: broken, histogram: broken, gauge: broken, log: broken },
  'never answers': { span: (_n, _a, fn) => (void fn(brokenSpan), new Promise(() => undefined)), start: () => brokenSpan, counter: broken, histogram: broken, gauge: broken, log: broken },
  'never calls': { span: () => new Promise(() => undefined), start: () => undefined as never, counter: broken, histogram: broken, gauge: broken, log: broken },
};
for (const [name, adapter] of Object.entries(adapters)) {
  test(`work goes on, once and at once, with telemetry that is ${name}`, async () => {
    const telemetry = safeTelemetry(adapter);
    let runs = 0;
    const work = telemetry.span('invoke_workflow', {}, async (span) => {
      runs += 1;
      span.setAttributes({ 'ameen.turn.status': 'answered' });
      span.recordError(new Error('x'));
      return 'the answer';
    });
    assert.equal(runs, 1, 'before anything is awaited');
    assert.equal(await work, 'the answer');
    const failure = new Error('of the work');
    await assert.rejects(telemetry.span('chat', {}, () => Promise.reject(failure)), (error) => error === failure);
    await assert.rejects(telemetry.span('chat', {}, () => { throw failure; }), (error) => error === failure);
    const span = telemetry.start('chat');
    span.setAttributes({});
    span.end();
    telemetry.counter('ameen.turns', 1);
    telemetry.histogram('gen_ai.retrieval.duration', 1);
    telemetry.gauge('ameen.actions.unfinished', 1);
    telemetry.log('info', 'server.started');
    assert.equal(runs, 1);
  });
}
