/** A collector that is away, hangs, refuses or is none: work goes on at once, what is held is bounded, and what is lost is counted. */
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { withTenant, type TelemetryPort } from '@ameen/kernel';
import { parseHeaders } from '../src/telemetry/collector.js';
import { Outbox } from '../src/telemetry/outbox.js';
import { Rounds } from '../src/telemetry/rounds.js';
import { collectorOf, telemetryTo, tenantOf, valuesOf, type Answering, type Collector } from './telemetry-kit.js';

const until = async (what: () => boolean, withinMs = 20_000): Promise<void> => {
  for (const end = Date.now() + withinMs; !what(); await new Promise((resolve) => setTimeout(resolve, 5))) if (Date.now() > end) throw new Error('it did not come to that');
};
const spansTo = ({ received }: Collector): number => received.filter(({ path }) => path === '/v1/traces').length;
const some = (port: TelemetryPort, count: number): void => {
  for (let index = 0; index < count; index += 1) port.start('retrieval').end();
};
const QUICK = { spansMs: 5, backoffMs: 1 };

test('each signal goes to its own path, as JSON, with the headers of the credential', async (t) => {
  const collector = await collectorOf(t);
  const { telemetry } = telemetryTo(`${collector.url}/otlp/`);
  await telemetry.open({ read: async () => 'authorization=Bearer%20one, x-scope=demo', forget: () => undefined });
  some(telemetry.port, 1);
  telemetry.log('warn', 'server.stop.unfinished', { inFlight: 2 });
  await telemetry.close(5000);
  assert.deepEqual(collector.received.map(({ path }) => path).sort(), ['/otlp/v1/logs', '/otlp/v1/metrics', '/otlp/v1/traces']);
  for (const { headers } of collector.received) assert.deepEqual([headers['content-type'], headers.authorization, headers['x-scope']], ['application/json', 'Bearer one', 'demo']);
  const [log] = collector.logs();
  assert.deepEqual([log?.severityText, log?.eventName, log?.body.stringValue, valuesOf(log?.attributes ?? [])], ['WARN', 'server.stop.unfinished', 'server.stop.unfinished', { 'ameen.count': 2, 'ameen.tenant.id': 'ameen-platform' }]);
});

test('a collector that hangs holds nobody up: work ends at once, the box stays bounded, and the stop keeps to its time', async (t) => {
  const collector = await collectorOf(t, () => undefined);
  const { telemetry, log } = telemetryTo(collector.url, { timing: { ...QUICK, requestMs: 50, capacity: 300 } });
  await telemetry.open();
  const began = performance.now();
  some(telemetry.port, 5000);
  assert.ok(performance.now() - began < 2000, 'nothing was waited for');
  assert.ok(telemetry.health().lost.traces >= 4700, 'what did not fit is counted');
  await until(() => telemetry.health().failing.traces === 'timeout');
  assert.ok(log.some(({ event, fields }) => event === 'telemetry.export.failing' && fields['signal'] === 'traces' && fields['reason'] === 'timeout'), 'and the log says so');
  const stopping = performance.now();
  await telemetry.close(400);
  assert.ok(performance.now() - stopping < 1500, String(performance.now() - stopping));
  assert.equal(telemetry.health().lost.traces, 5000, 'every one of them');
  assert.deepEqual(log.at(-1)?.event, 'telemetry.unsent');
});

test('one that comes back gets what was kept, once, and the losses with it', async (t) => {
  const away: Answering = () => ({ status: 503, headers: { 'retry-after': '0' } });
  const collector = await collectorOf(t, away);
  const { telemetry, log } = telemetryTo(collector.url, { timing: { ...QUICK, capacity: 10 } });
  await telemetry.open();
  some(telemetry.port, 12);
  await until(() => spansTo(collector) >= 2);
  collector.answer = () => ({});
  const refused = collector.received.length;
  await until(() => telemetry.health().failing.traces === undefined && collector.received.length > refused);
  const taken = JSON.parse(collector.received.filter(({ path }) => path === '/v1/traces').at(-1)?.text ?? '{}') as { resourceSpans: { scopeSpans: { spans: object[] }[] }[] };
  assert.equal(taken.resourceSpans[0]?.scopeSpans[0]?.spans.length, 10);
  assert.ok(log.some(({ event }) => event === 'telemetry.export.restored'));
  await telemetry.close(5000);
  const lost = collector.metrics().get('ameen.telemetry.lost')?.sum?.dataPoints ?? [];
  assert.deepEqual(lost.map(({ attributes, asDouble }) => [valuesOf(attributes)['ameen.telemetry.signal'], valuesOf(attributes)['ameen.telemetry.loss'], asDouble]), [['traces', 'queue_full', 2]]);
});

test('a batch that is never taken is let go of after several tries, so that the next has its turn', async (t) => {
  const collector = await collectorOf(t, ({ path }) => (path === '/v1/traces' ? { status: 503 } : {}));
  const { telemetry } = telemetryTo(collector.url, { timing: QUICK });
  await telemetry.open();
  some(telemetry.port, 3);
  await until(() => telemetry.health().lost.traces === 3);
  assert.equal(spansTo(collector), 5);
  await telemetry.close(1000);
});

for (const [name, answer, reason] of [
  ['refuses the request', () => ({ status: 400, body: '{"message":"no"}' }), 'status_400'],
  ['answers with a page', () => ({ headers: { 'content-type': 'text/html' }, body: '<html>Sign in</html>' }), 'not_a_collector'],
  ['answers with a list', () => ({ body: '[]' }), 'not_a_collector'],
  ['answers without end', () => ({ body: 'x'.repeat(1_000_000) }), 'not_a_collector'],
  ['sends elsewhere', () => ({ status: 307, headers: { location: 'http://127.0.0.1:1/v1/traces' } }), 'status_307'],
] as [string, Answering, string][]) {
  test(`one that ${name} is not asked the same again`, async (t) => {
    const collector = await collectorOf(t, (one, count) => (one.path === '/v1/traces' ? answer(one, count) : {}));
    const { telemetry } = telemetryTo(collector.url, { timing: QUICK });
    await telemetry.open();
    some(telemetry.port, 2);
    await until(() => telemetry.health().lost.traces === 2);
    assert.equal(telemetry.health().failing.traces, reason);
    await telemetry.close(1000);
    assert.equal(spansTo(collector), 1);
  });
}

test('records a collector refused are counted from its answer', async (t) => {
  const collector = await collectorOf(t, ({ path }) => (path === '/v1/traces' ? { body: '{"partialSuccess":{"rejectedSpans":"2","errorMessage":"too old"}}' } : { body: '' }));
  const { telemetry } = telemetryTo(collector.url);
  await telemetry.open();
  some(telemetry.port, 5);
  await telemetry.close(5000);
  assert.deepEqual(telemetry.health().lost, { traces: 2, metrics: 0, logs: 0 });
});

test('a loss belongs to the tenant whose record it was, not to whoever was at work when it was lost', async (t) => {
  let refusing = true;
  const collector = await collectorOf(t, ({ path }) => (path === '/v1/traces' && refusing ? { status: 400 } : {}));
  const { telemetry } = telemetryTo(collector.url, { timing: { capacity: 3 } });
  await telemetry.open();
  const begun = (id: string) => withTenant(tenantOf(id), () => telemetry.port.start('retrieval'));
  const [late, ...three] = [begun('demo-shop'), begun('demo-shop'), begun('demo-shop'), begun('demo-bank')];
  for (const span of three) span.end();
  withTenant(tenantOf('demo-hotel'), () => late?.end());
  await telemetry.flush(5000);
  refusing = false;
  await telemetry.close(5000);
  const lost = collector.metrics().get('ameen.telemetry.lost')?.sum?.dataPoints ?? [];
  assert.deepEqual(lost.map(({ attributes, asDouble }) => [valuesOf(attributes)['ameen.tenant.id'], valuesOf(attributes)['ameen.telemetry.loss'], asDouble]), [['demo-shop', 'queue_full', 1], ['demo-shop', 'refused', 2], ['demo-bank', 'refused', 1]]);
  assert.equal(telemetry.health().lost.traces, 4);
});

test('which records of a request a collector refused is not known: they are one tenant\'s only when all of it was', async (t) => {
  const collector = await collectorOf(t, ({ path }) => (path === '/v1/traces' ? { body: '{"partialSuccess":{"rejectedSpans":1}}' } : {}));
  const { telemetry } = telemetryTo(collector.url);
  await telemetry.open();
  for (const tenants of [['demo-shop', 'demo-shop'], ['demo-shop', 'demo-bank']]) {
    for (const id of tenants) withTenant(tenantOf(id), () => some(telemetry.port, 1));
    await telemetry.flush(5000);
  }
  await telemetry.close(5000);
  assert.deepEqual((collector.metrics().get('ameen.telemetry.lost')?.sum?.dataPoints ?? []).map(({ attributes, asDouble }) => [valuesOf(attributes)['ameen.tenant.id'], asDouble]), [['demo-shop', 1], ['ameen-platform', 1]]);
});

/** Time that a test moves. */
const step = async (t: TestContext, ms: number): Promise<void> => {
  t.mock.timers.tick(ms);
  for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
};

test('a collector that says when to come again is left alone until then, for five minutes at most, and the box stays bounded', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const asked: number[] = [];
  const waits = [120_000, 999_000, 0];
  let lost = 0;
  const box = new Outbox<number>({ capacity: 10, batch: 5, everyMs: 5000, backoffMs: 1000, random: () => 0, onState: () => undefined, onLoss: (_loss, count) => void (lost += count), send: async (batch) => (asked.push(batch.length), { how: 'again', reason: 'status_429', afterMs: waits[asked.length - 1] ?? 0 }) });
  box.open();
  box.add(1);
  await step(t, 5000);
  assert.deepEqual(asked, [1]);
  for (let more = 0; more < 20; more += 1) box.add(more);
  assert.deepEqual([box.waiting, lost], [10, 11]);
  await step(t, 119_999);
  assert.equal(asked.length, 1, 'it asked for two minutes');
  await step(t, 1);
  assert.equal(asked.length, 2);
  await step(t, 299_999);
  assert.equal(asked.length, 2);
  await step(t, 1);
  assert.equal(asked.length, 3, 'nobody can switch telemetry off for longer');
  await step(t, 2000);
  assert.equal(asked.length, 4, 'and with nothing said the pause is our own');
});

test('the rounds of the figures keep to that as well', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let sent = 0;
  const waits = [120_000, 999_000, 1000];
  const rounds = new Rounds(30_000, async () => waits[(sent += 1) - 1]);
  rounds.open();
  for (const [ms, count] of [[30_000, 1], [119_999, 1], [1, 2], [299_999, 2], [1, 3], [29_999, 3], [1, 4], [30_000, 5]] as const) {
    await step(t, ms);
    assert.equal(sent, count, String(ms));
  }
});

test('nobody listens there: the same as one that is away', async () => {
  const { telemetry } = telemetryTo('http://127.0.0.1:1', { timing: QUICK });
  await telemetry.open();
  some(telemetry.port, 1);
  await until(() => telemetry.health().failing.traces === 'no_connection');
  await telemetry.close(1000);
  assert.equal(telemetry.health().lost.traces, 1);
});

test('the credential comes by its reference: a new one is taken up, and one that cannot be used stops the start without being told', async (t) => {
  let key = 'authorization=Bearer%20old';
  let forgotten = 0;
  const collector = await collectorOf(t, ({ headers }) => (headers.authorization === 'Bearer new' ? {} : { status: 401 }));
  const { telemetry, log } = telemetryTo(collector.url, { timing: QUICK });
  await telemetry.open({ read: async () => key, forget: () => void (forgotten += 1, key = 'authorization=Bearer%20new') });
  some(telemetry.port, 1);
  await until(() => forgotten === 1);
  some(telemetry.port, 1);
  await until(() => telemetry.health().failing.traces === undefined && spansTo(collector) === 2);
  await telemetry.close(1000);
  assert.doesNotMatch(JSON.stringify(log), /Bearer/);
  for (const wrong of ['', 'hunter2', 'authorization', 'a b=c', 'host=elsewhere', 'x=%zz', 'x=a%0d%0ay: b', 'x=1,x=2', 'content-type=text/plain']) {
    const { telemetry: other } = telemetryTo(collector.url);
    await assert.rejects(other.open({ read: async () => wrong, forget: () => undefined }), (error: Error) => /TELEMETRY_HEADERS_REF/.test(error.message) && (wrong === '' || !error.message.includes(wrong)));
  }
  assert.deepEqual(parseHeaders('Api-Key=a=b%2C'), { 'api-key': 'a=b,' });
});
