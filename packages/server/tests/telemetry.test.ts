/** What telemetry makes of the work it watches: spans under their parents, figures in their series, and nothing that has no place on the closed list. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ErrorCodes, PlatformError, TELEMETRY_METRICS, bindTenantContext, withTenant, type TelemetryAttributes, type TelemetryPort } from '@ameen/kernel';
import { Meter } from '../src/telemetry/meter.js';
import { collectorOf, telemetryTo, tenantOf, valuesOf, type OtlpSpan } from './telemetry-kit.js';

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** One turn as the modules make it: a model call that is not one function, and an action with its system below it. */
async function turnOf(port: TelemetryPort, tenant: string, channel: string, waits: readonly number[]): Promise<void> {
  await withTenant(tenantOf(tenant), () => port.span('invoke_workflow', { 'ameen.channel': channel }, async (turn) => {
    await pause(waits[0] ?? 0);
    const call = port.start('chat', { 'gen_ai.request.model': `model-of-${tenant}` });
    await pause(waits[1] ?? 0);
    await port.span('ameen.action', { 'gen_ai.tool.name': `tool-of-${tenant}` }, () => port.span('execute_tool', { 'gen_ai.tool.name': `tool-of-${tenant}` }, () => pause(waits[2] ?? 0)));
    call.end();
    port.counter('ameen.turns', 1, { 'ameen.turn.status': 'answered', 'ameen.turn.strategy': 'fast' });
    port.log('info', 'worker.turn.resumed');
    turn.setAttributes({ 'ameen.turn.status': 'answered' });
  }));
}

test('spans keep their parent across every await, and turns of several tenants at once never mix', async (t) => {
  const collector = await collectorOf(t);
  const { telemetry } = telemetryTo(collector.url);
  await telemetry.open();
  const tenants = ['demo-bank', 'demo-hotel', 'demo-shop', 'demo-clinic'];
  await Promise.all(tenants.flatMap((tenant, index) => [turnOf(telemetry.port, tenant, 'web', [index, 7 - index, 3]), turnOf(telemetry.port, tenant, 'voice', [5 - index, index, 1])]));
  await telemetry.close(5000);
  const spans = collector.spans();
  assert.equal(spans.length, 8 * 4);
  const byId = new Map(spans.map((span) => [span.spanId, span]));
  assert.equal(byId.size, spans.length);
  const turns = spans.filter(({ name }) => name === 'invoke_workflow');
  assert.equal(new Set(turns.map(({ traceId }) => traceId)).size, 8, 'a trace for each turn');
  assert.ok(turns.every(({ parentSpanId }) => parentSpanId === undefined));
  const parentOf = (span: OtlpSpan): string | undefined => byId.get(span.parentSpanId ?? '')?.name;
  for (const span of spans) {
    const { 'ameen.tenant.id': tenant, 'ameen.channel': channel } = valuesOf(span.attributes);
    const root = turns.find(({ traceId }) => traceId === span.traceId) as OtlpSpan;
    assert.deepEqual([tenant, channel], [valuesOf(root.attributes)['ameen.tenant.id'], valuesOf(root.attributes)['ameen.channel']], span.name);
    if (span === root) continue;
    assert.equal(span.name.split(' ')[1]?.split('-of-')[1], tenant, span.name);
    assert.equal(parentOf(span), span.name.startsWith('execute_tool') ? `ameen.action tool-of-${tenant as string}` : 'invoke_workflow', span.name);
    assert.ok(BigInt(span.startTimeUnixNano) >= BigInt(root.startTimeUnixNano) && BigInt(span.endTimeUnixNano) <= BigInt(root.endTimeUnixNano), span.name);
  }
  assert.deepEqual([...new Set(spans.map(({ name, kind }) => `${name.split(' ')[0]} ${kind}`))].sort(), ['ameen.action 1', 'chat 3', 'execute_tool 1', 'invoke_workflow 1']);
  const { dataPoints = [] } = collector.metrics().get('ameen.turns')?.sum ?? {};
  assert.deepEqual(dataPoints.map(({ attributes, asDouble }) => [valuesOf(attributes)['ameen.tenant.id'], valuesOf(attributes)['ameen.channel'], asDouble]).sort(), tenants.flatMap((tenant) => [[tenant, 'voice', 1], [tenant, 'web', 1]]).sort());
  for (const { traceId, attributes } of collector.logs()) assert.equal(valuesOf(attributes)['ameen.tenant.id'], valuesOf(turns.find((turn) => turn.traceId === traceId)?.attributes ?? [])['ameen.tenant.id']);
  assert.equal(telemetry.health().leftOut, 0);
});

test('work for the platform that a turn set off is no part of the tenant\'s trace', async (t) => {
  const collector = await collectorOf(t);
  const { telemetry } = telemetryTo(collector.url);
  await telemetry.open();
  const outside = bindTenantContext((fn: () => Promise<void>) => fn());
  await withTenant(tenantOf('demo-shop'), () => telemetry.port.span('invoke_workflow', { 'ameen.channel': 'web' }, () => outside(() => telemetry.port.span('chat', { 'gen_ai.request.model': 'new-model' }, async () => undefined))));
  await telemetry.close(5000);
  const [chat, turn] = collector.spans();
  assert.equal(chat?.name, 'chat new-model');
  assert.equal(chat?.parentSpanId, undefined);
  assert.notEqual(chat?.traceId, turn?.traceId);
  assert.deepEqual(valuesOf(chat?.attributes ?? []), { 'gen_ai.operation.name': 'chat', 'gen_ai.request.model': 'new-model', 'ameen.tenant.id': 'ameen-platform' });
});

test('a failure is a status and one word, on the span and on its time', async (t) => {
  const collector = await collectorOf(t);
  const { telemetry } = telemetryTo(collector.url);
  await telemetry.open();
  const secret = 'the card 4111 1111 1111 1111 of Sara';
  await assert.rejects(telemetry.port.span('execute_tool', { 'gen_ai.tool.name': 'orders.status' }, () => Promise.reject(new PlatformError(ErrorCodes.UNAVAILABLE, secret, { details: { reason: 'system_away' } }))));
  await assert.rejects(telemetry.port.span('retrieval', {}, () => Promise.reject(new Error(secret))));
  await telemetry.close(5000);
  assert.deepEqual(collector.spans().map(({ status, attributes }) => [status, valuesOf(attributes)['error.type']]), [[{ code: 2 }, 'system_away'], [{ code: 2 }, 'internal']]);
  assert.equal(valuesOf(collector.metrics().get('gen_ai.execute_tool.duration')?.histogram?.dataPoints[0]?.attributes ?? [])['error.type'], 'system_away');
  assert.ok(collector.received.every(({ text }) => !text.includes('4111') && !text.includes('Sara')));
});

test('what has no place on the list, or not its form, or looks personal, does not leave and is counted', async (t) => {
  const collector = await collectorOf(t);
  const { telemetry } = telemetryTo(collector.url);
  await telemetry.open();
  const wrong = { 'user.name': 'Sara', 'gen_ai.input.messages': 'hello', 'gen_ai.tool.name': 'where is my order', 'ameen.turn.id': 'session-0501234567', 'error.type': 'AE070331234567890123456', 'ameen.turn.status': 'whatever', 'ameen.model.route': '4111111111111111x' } as TelemetryAttributes;
  await telemetry.port.span('ameen.action', wrong, async (span) => span.setAttributes(wrong));
  telemetry.port.log('error', 'server.alert', wrong);
  telemetry.port.counter('ameen.action.requests', 1, wrong);
  telemetry.log('error', 'server.start.failed', { stage: 'store', code: 'unavailable', detail: 'postgres://user:password@host', hint: 'Sara', record: '_ameen.host.example', tenant: 'demo-shop' });
  await telemetry.close(5000);
  const [span] = collector.spans();
  assert.equal(span?.name, 'ameen.action');
  assert.deepEqual(valuesOf(span?.attributes ?? []), { 'ameen.tenant.id': 'ameen-platform' });
  assert.deepEqual(collector.logs().map(({ attributes }) => valuesOf(attributes)), [{ 'ameen.tenant.id': 'ameen-platform' }, { 'ameen.stage': 'store', 'error.type': 'unavailable', 'ameen.tenant.id': 'demo-shop' }]);
  assert.equal(telemetry.health().leftOut, 4 * 7);
});

test('the model names of an operator are kept, with the date many end in', async (t) => {
  const collector = await collectorOf(t);
  const { telemetry } = telemetryTo(collector.url);
  await telemetry.open();
  const models = ['claude-sonnet-4-5-20250929', 'gpt-4o-2024-08-06', 'org/llama-3.3-70b-instruct:latest'];
  for (const model of models) telemetry.port.start('chat', { 'gen_ai.request.model': model }).end();
  await telemetry.close(5000);
  assert.deepEqual(collector.spans().map(({ name }) => name), models.map((model) => `chat ${model}`));
});

test('figures: counters add up, a gauge is what it was last, and a bound belongs to the bucket below it', async (t) => {
  const collector = await collectorOf(t);
  const { telemetry } = telemetryTo(collector.url);
  await telemetry.open();
  const { port } = telemetry;
  for (const value of [1, 2, -5, Number.NaN]) port.counter('ameen.incidents', value, { 'ameen.incident': 'damagedLedgers' });
  for (const value of [9, 4]) port.gauge('ameen.actions.unfinished', value);
  for (const value of [0.01, 0.011, 1000]) port.histogram('gen_ai.retrieval.duration', value);
  await telemetry.flush(5000);
  port.counter('ameen.incidents', 1, { 'ameen.incident': 'damagedLedgers' });
  await telemetry.close(5000);
  const metrics = collector.metrics();
  const incidents = metrics.get('ameen.incidents');
  assert.deepEqual([incidents?.sum?.isMonotonic, incidents?.sum?.aggregationTemporality, incidents?.sum?.dataPoints[0]?.asDouble], [true, 2, 4], 'everything since the start, so that a round which was lost is made good');
  assert.equal(metrics.get('ameen.actions.unfinished')?.gauge?.dataPoints[0]?.asDouble, 4);
  const [point] = metrics.get('gen_ai.retrieval.duration')?.histogram?.dataPoints ?? [];
  const bounds = TELEMETRY_METRICS['gen_ai.retrieval.duration'].buckets;
  assert.deepEqual(point?.explicitBounds, [...bounds]);
  assert.deepEqual(point?.bucketCounts, ['1', '1', ...Array.from({ length: bounds.length - 2 }, () => '0'), '1']);
  assert.deepEqual([point?.count, point?.sum], ['3', 1000.021]);
});

test('series are bounded: what comes after the last place is counted together', () => {
  const meter = new Meter(4);
  for (let tool = 0; tool < 10; tool += 1) meter.record('ameen.action.requests', 1, 'demo-shop', { 'gen_ai.tool.name': `tool-${tool}` });
  meter.record('ameen.action.requests', 1, 'demo-shop', { 'gen_ai.tool.name': 'tool-0' });
  meter.record('ameen.action.requests', 1, 'demo-shop', { 'gen_ai.tool.name': 'tool-0', 'ameen.turn.id': 'turn_x' });
  const points = meter.points();
  assert.equal(points.length, 4);
  assert.deepEqual(points.map(({ attributes, state }) => [attributes['gen_ai.tool.name'] ?? attributes['otel.metric.overflow'], state]), [['tool-0', 3], ['tool-1', 1], ['tool-2', 1], [true, 7]], 'a turn is no label, whoever gives it');
});

test('a part of the traces is kept whole, and the figures count every turn', async (t) => {
  const collector = await collectorOf(t);
  const { telemetry } = telemetryTo(collector.url, { config: { sampleRatio: 0.5 } });
  await telemetry.open();
  await Promise.all(Array.from({ length: 200 }, () => turnOf(telemetry.port, 'demo-shop', 'web', [])));
  await telemetry.close(5000);
  const spans = collector.spans();
  const traces = new Set(spans.map(({ traceId }) => traceId));
  assert.ok(traces.size > 50 && traces.size < 150, String(traces.size));
  assert.equal(spans.length, traces.size * 4);
  assert.equal(collector.metrics().get('ameen.turns')?.sum?.dataPoints[0]?.asDouble, 200);
  assert.equal(collector.metrics().get('gen_ai.invoke_agent.duration')?.histogram?.dataPoints[0]?.count, '200');
});

test('none does nothing, and console writes the same to the standard output, with the log where it was', async () => {
  const off = telemetryTo(undefined, { config: { exporter: 'none' } });
  await off.telemetry.open();
  await turnOf(off.telemetry.port, 'demo-shop', 'web', []);
  off.telemetry.log('info', 'server.started', { port: 1 });
  await off.telemetry.close(1000);
  assert.deepEqual(off.log, [{ level: 'info', event: 'server.started', fields: { port: 1 } }]);
  const lines: string[] = [];
  const { telemetry, log } = telemetryTo(undefined, { config: { exporter: 'console' }, write: (line) => void lines.push(line) });
  await telemetry.open();
  await turnOf(telemetry.port, 'demo-shop', 'web', []);
  telemetry.log('info', 'server.started');
  await telemetry.close(1000);
  assert.deepEqual(log.map(({ event }) => event), ['server.started']);
  const sent = lines.map((line) => Object.keys(JSON.parse(line) as object)[0]);
  assert.deepEqual([...new Set(sent)].sort(), ['resourceLogs', 'resourceMetrics', 'resourceSpans']);
});
