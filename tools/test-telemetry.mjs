/**
 * What the server says of itself, read by a program that is not ours: the Collector of OpenTelemetry takes
 * the traces, the figures and the log of real turns over OTLP and writes down what it understood. That is
 * compared, record by record, with what was sent: a name, a number or a form it does not know is gone there.
 * Usage: npm run test:telemetry, with podman or docker.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { TELEMETRY_METRICS } from '@ameen/kernel';
import { startServer } from '@ameen/server';
import { PACK_HOOKS } from '../dist/packs/hooks.js';
import { createDemoSignIn, seedDemoTenant } from './lib/demo.mjs';
import { findEngine, run } from './lib/engine.mjs';
import { repoRoot } from './lib/files.mjs';
import { send } from './lib/http-client.mjs';

const IMAGE = 'docker.io/otel/opentelemetry-collector:0.167.0@sha256:5aa3a4501ec3748a48ec7bc1558ce8803d8250f3f859cd8fbc789f3f771dac83';
/** JSON is YAML too. */
const CONFIG = JSON.stringify({
  receivers: { otlp: { protocols: { http: { endpoint: '0.0.0.0:4318' } } } },
  exporters: { file: { path: '/out/received.jsonl' } },
  service: { telemetry: { metrics: { level: 'none' } }, pipelines: Object.fromEntries(['traces', 'metrics', 'logs'].map((signal) => [signal, { receivers: ['otlp'], exporters: ['file'] }])) },
});

/** @typedef {Record<string, any>} Plain */

/** Without what says nothing: a field that is empty, or none, means the same as one that is not there. @param {any} value @returns {any} */
function plain(value) {
  if (Array.isArray(value)) return value.map(plain);
  if (value === null || typeof value !== 'object') return value;
  const kept = Object.entries(value).map(([key, one]) => /** @type {[string, any]} */ ([key, plain(one)]));
  return Object.fromEntries(kept.filter(([, one]) => one !== '' && one !== undefined && !(typeof one === 'object' && Object.keys(one).length === 0)).sort(([a], [b]) => (a < b ? -1 : 1)));
}

/** Every record of a signal with who sent it, in an order that does not depend on how they were packed. @param {readonly Plain[]} batches */
function recordsOf(batches) {
  /** @param {string} outer @param {string} inner @param {string} list */
  const all = (outer, inner, list) => batches.flatMap((batch) => (batch[outer] ?? []).flatMap((/** @type {Plain} */ whole) => whole[inner].flatMap((/** @type {Plain} */ part) => part[list].map((/** @type {Plain} */ record) => JSON.stringify(plain({ resource: whole['resource'], scope: part['scope'], record })))))).sort();
  return { spans: all('resourceSpans', 'scopeSpans', 'spans'), metrics: all('resourceMetrics', 'scopeMetrics', 'metrics'), logs: all('resourceLogs', 'scopeLogs', 'logRecords') };
}

/** Turns of two tenants, one with a change that is confirmed and one that fails to be understood. @param {string} endpoint @returns {Promise<Plain[]>} what was sent */
async function talk(endpoint) {
  /** @type {Plain[]} */
  const sent = [];
  const network = globalThis.fetch;
  globalThis.fetch = (url, init) => {
    if (String(url).startsWith(endpoint)) sent.push(JSON.parse(String(init?.body)));
    return network(url, init);
  };
  try {
    const server = await startServer({ config: { environment: 'test', packs: { directory: join(repoRoot, 'packs') }, server: { port: 0 }, telemetry: { exporter: 'otlp', endpoint, logLevel: 'debug' } }, hooks: PACK_HOOKS, log: () => undefined });
    const signIn = createDemoSignIn();
    for (const [tenant, pack] of /** @type {const} */ ([['demo-shop', 'generic'], ['demo-bank', 'bank']])) {
      await seedDemoTenant(server.modules, { tenant, pack, signIn });
      const token = signIn.token(tenant, 'cust-1');
      const say = async (/** @type {string} */ path, /** @type {object} */ body) => {
        const answer = await send(server.address, `${tenant}.localhost`, path, { token, body });
        assert.equal(answer.status, 200, answer.text);
        return answer.json;
      };
      const { sessionId } = await say('/v1/disclosure', {});
      for (const [index, text] of ['track my order DS-20417', 'cancel order DS-20417', 'yes', 'show my cards', 'the staff ignored me'].entries()) await say('/v1/chat', { sessionId, idempotencyKey: `${tenant}-collector-${index}`, input: { kind: 'text', text } });
    }
    await server.caretaker.round();
    // Figures go out from time to time; here they go once more, and with the stop a last time.
    await server.modules.telemetry.flush(5000);
    await server.stop();
    assert.deepEqual(server.modules.telemetry.health(), { lost: { traces: 0, metrics: 0, logs: 0 }, leftOut: 0, failing: {} }, 'the collector took all of it');
  } finally {
    globalThis.fetch = network;
  }
  return sent;
}

/** @param {string} endpoint */
async function untilReady(endpoint) {
  for (const deadline = Date.now() + 60_000; Date.now() < deadline; await sleep(200)) {
    const status = await fetch(`${endpoint}/v1/traces`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }).then((response) => response.status, () => 0);
    if (status === 200) return;
  }
  throw new Error('the collector did not become ready within a minute');
}

/** @param {readonly Plain[]} sent @param {readonly Plain[]} received */
function compare(sent, received) {
  const [ours, theirs] = [recordsOf(sent), recordsOf(received)];
  for (const signal of /** @type {const} */ (['spans', 'metrics', 'logs'])) {
    assert.ok(ours[signal].length > 0, `no ${signal} were sent`);
    assert.deepEqual(theirs[signal], ours[signal], `the collector understood other ${signal} than were sent`);
  }
  const spans = received.flatMap((batch) => (batch['resourceSpans'] ?? []).flatMap((/** @type {Plain} */ one) => one['scopeSpans'].flatMap((/** @type {Plain} */ part) => part['spans'])));
  const names = new Set(spans.map(({ name }) => String(name).split(' ', 1)[0]));
  for (const name of ['invoke_workflow', 'chat', 'execute_tool', 'retrieval', 'ameen.action', 'ameen.policy', 'ameen.check']) assert.ok(names.has(name), `no span ${name}`);
  for (const metric of received.flatMap((batch) => (batch['resourceMetrics'] ?? []).flatMap((/** @type {Plain} */ one) => one['scopeMetrics'].flatMap((/** @type {Plain} */ part) => part['metrics'])))) {
    const rule = TELEMETRY_METRICS[/** @type {keyof typeof TELEMETRY_METRICS} */ (metric.name)];
    assert.ok(rule && metric[rule.kind === 'counter' ? 'sum' : rule.kind] && metric.unit === rule.unit, `${metric.name} came as another kind of figure`);
  }
  return Object.entries(theirs).map(([signal, list]) => `${list.length} ${signal}`).join(', ');
}

const engine = findEngine();
const name = `ameen-test-collector-${process.pid}`;
const directory = mkdtempSync(join(tmpdir(), 'ameen-collector-'));
const remove = () => void run(engine, ['rm', '--force', '--volumes', name]);
process.on('SIGINT', () => (remove(), process.exit(130)));
/** @param {readonly string[]} args @param {string} what */
const done = (args, what) => {
  const { status, stdout, stderr } = run(engine, args);
  if (status !== 0) throw new Error(`${engine} could not ${what}: ${stderr}`);
  return stdout;
};
try {
  done(['run', '--detach', '--name', name, '--user', '0', '--volume', '/out', '--publish', '127.0.0.1::4318', '--env', `COLLECTOR=${CONFIG}`, IMAGE, '--config=env:COLLECTOR'], `start ${IMAGE}`);
  const port = /:(\d+)\s*$/m.exec(done(['port', name, '4318/tcp'], 'say its port'))?.[1];
  const endpoint = `http://127.0.0.1:${port}`;
  await untilReady(endpoint).catch((error) => {
    throw new Error(`${error.message}: ${run(engine, ['logs', name]).stderr}`);
  });
  const sent = await talk(endpoint);
  // It writes the last of it when it stops.
  done(['stop', '--time', '20', name], 'stop it');
  const file = join(directory, 'received.jsonl');
  done(['cp', `${name}:/out/received.jsonl`, file], 'read what it wrote');
  const received = readFileSync(file, 'utf8').trim().split('\n').map((line) => /** @type {Plain} */ (JSON.parse(line)));
  console.log(`test:telemetry: ${IMAGE.split('@', 1)[0]} under ${engine} understood everything that was sent: ${compare(sent, received)}`);
} finally {
  remove();
  rmSync(directory, { recursive: true, force: true, maxRetries: 5 });
}
