/**
 * The alerts and dashboards of deploy/observability with the programs they are for. Prometheus' own test program
 * lets each alert fire on a made-up day and stay quiet on another. A real Prometheus takes the figures of a real
 * server over OTLP: the names it gives them are compared with those the rules are checked against, and every
 * rule and every query of a dashboard is asked of it. A real Grafana takes the dashboards.
 * Usage: npm run test:observability, with podman or docker.
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { TELEMETRY_ATTRIBUTES, TELEMETRY_METRICS } from '@ameen/kernel';
import { ALERT_CASES, promtoolFile } from './lib/alert-cases.mjs';
import { demoTurns } from './lib/demo-turns.mjs';
import { findEngine, run } from './lib/engine.mjs';
import { repoRoot } from './lib/files.mjs';
import { RULES, filledIn, queriesOf, readBoards, readRules } from './lib/observability.mjs';
import { prometheusNames } from './lib/prometheus-names.mjs';

const PROMETHEUS = 'docker.io/prom/prometheus:v3.17.0@sha256:a6f2ddb4d32d78318cb4b13444db5bc15121785be19b74599ae1067a9a20761c';
const GRAFANA = 'docker.io/grafana/grafana:13.4.1@sha256:5733544633c2af3000acf7cb689848aaa9a87f8562d15e3f27b3f0f1341263a7';
const CONFIG = JSON.stringify({ global: { evaluation_interval: '2s' }, rule_files: ['ameen.rules.yaml'], storage: { tsdb: { out_of_order_time_window: '30m' } } });

const JSON_BODY = { 'content-type': 'application/json' };

const engine = findEngine();
const directory = mkdtempSync(join(tmpdir(), 'ameen-observability-'));
/** @type {string[]} */
const made = [];
/** The last first: Grafana lives in the network of Prometheus. */
const remove = () => void made.splice(0).reverse().forEach((name) => run(engine, ['rm', '--force', '--volumes', name]));
process.on('SIGINT', () => (remove(), process.exit(130)));

/** @param {readonly string[]} args @param {string} what */
function done(args, what) {
  const { status, stdout, stderr } = run(engine, args);
  if (status !== 0) throw new Error(`${engine} could not ${what}: ${stdout}${stderr}`);
  return stdout;
}
/** A container with our files in it. They are copied, so that nothing of this machine has to be shared with it. @param {string} kind @param {string} image @param {readonly string[]} before @param {readonly string[]} after */
function container(kind, image, before, after) {
  const name = `ameen-test-${kind}-${process.pid}`;
  done(['create', '--name', name, ...before, image, ...after], `make a container of ${image}`);
  made.push(name);
  return name;
}
/** @param {string} name @param {number} port */
const addressOf = (name, port) => `http://127.0.0.1:${/:(\d+)\s*$/m.exec(done(['port', name, `${port}/tcp`], 'say its port'))?.[1]}`;

/** @param {string} url @param {RequestInit} [init] @returns {Promise<any>} */
async function json(url, init) {
  const response = await fetch(url, init);
  const text = await response.text();
  assert.ok(response.ok, `${url}: ${response.status} ${text.slice(0, 500)}`);
  return JSON.parse(text);
}
/** @param {string} name @param {string} url */
async function untilReady(name, url) {
  for (const deadline = Date.now() + 120_000; Date.now() < deadline; await sleep(300)) if (await fetch(url).then(({ ok }) => ok, () => false)) return;
  throw new Error(`${name} did not become ready: ${run(engine, ['logs', name]).stderr.slice(-2000)}`);
}

/** Prometheus' own test program, on the rules as they are. */
function tryAlerts() {
  const alerts = readRules().flatMap(({ rules }) => rules).flatMap(({ alert, labels = {}, annotations = {} }) => (alert === undefined ? [] : [{ alert, labels, annotations }]));
  assert.deepEqual(alerts.map(({ alert }) => alert).sort(), Object.keys(ALERT_CASES).sort());
  writeFileSync(join(directory, 'rules', 'days.json'), promtoolFile(alerts, 'ameen.rules.yaml'));
  const name = container('promtool', PROMETHEUS, ['--entrypoint', 'sh', '--workdir', '/etc/prometheus'], ['-c', 'promtool check rules --lint=all --lint-fatal ameen.rules.yaml && promtool test rules days.json']);
  done(['cp', `${join(directory, 'rules')}/.`, `${name}:/etc/prometheus`], 'copy the rules');
  const { status, stdout, stderr } = run(engine, ['start', '--attach', name]);
  if (status !== 0) throw new Error(`promtool: ${stdout}${stderr}`);
  return `${alerts.length} alerts fire on their day and stay quiet on another`;
}

/** Every metric once with every label it can have, through the platform's own way of writing them. @param {import('@ameen/kernel').TelemetryPort} port */
function sendAll(port) {
  /** @param {string} name @returns {string | number | boolean} */
  const valueOf = (name) => {
    const form = TELEMETRY_ATTRIBUTES[/** @type {keyof typeof TELEMETRY_ATTRIBUTES} */ (name)];
    return typeof form === 'object' ? (form[0] ?? '') : form === 'flag' ? true : form === 'count' || form === 'number' ? 1 : 'some_word';
  };
  for (const [name, { kind, labels }] of Object.entries(TELEMETRY_METRICS)) {
    const write = /** @type {(name: string, value: number, attributes: object) => void} */ (port[kind]);
    write(name, 1, { ...Object.fromEntries(labels.map((label) => [label, valueOf(label)])), 'ameen.tenant.id': 'demo-hotel' });
  }
}

/** @param {string} at */
async function compareNames(at) {
  const names = prometheusNames();
  const { data } = await json(`${at}/api/v1/label/__name__/values`);
  // `target_info` holds what is known of the server itself.
  const found = data.filter((/** @type {string} */ name) => !name.includes(':') && !['target_info', 'ALERTS', 'ALERTS_FOR_STATE'].includes(name));
  assert.deepEqual(found.sort(), [...names.keys()].sort(), 'Prometheus gives the metrics the names the rules are checked against');
  for (const [name, { labels }] of names) {
    const series = (await json(`${at}/api/v1/series?${new URLSearchParams({ 'match[]': `${name}{ameen_tenant_id="demo-hotel"}` })}`)).data;
    const has = new Set(series.flatMap((/** @type {object} */ one) => Object.keys(one)).filter((/** @type {string} */ label) => label !== '__name__'));
    assert.deepEqual([...has].sort(), [...labels.keys()].filter((label) => label !== 'otel_metric_overflow').sort(), name);
  }
  return names.size;
}

/** @param {string} at */
async function askAll(at) {
  for (const deadline = Date.now() + 60_000; ; await sleep(500)) {
    const groups = (await json(`${at}/api/v1/rules`)).data.groups;
    const rules = groups.flatMap((/** @type {any} */ group) => group.rules);
    if (rules.every((/** @type {any} */ rule) => rule.health === 'ok') && rules.length === readRules().flatMap((group) => group.rules).length) break;
    if (Date.now() > deadline) throw new Error(`rules that cannot be asked: ${JSON.stringify(rules.filter((/** @type {any} */ rule) => rule.health !== 'ok'))}`);
  }
  let asked = 0;
  let answered = 0;
  for (const board of readBoards()) for (const query of queriesOf(board)) {
    const { data } = await json(`${at}/api/v1/query?${new URLSearchParams({ query: filledIn(query) })}`);
    asked += 1;
    if (data.result.length > 0) answered += 1;
  }
  return `${asked} queries of dashboards, ${answered} of them with an answer`;
}

/** What every panel asks, sent through Grafana as the panel has it: a field of a wrong kind shows only there. @param {string} grafana */
async function askPanels(grafana) {
  const panels = readBoards().flatMap(({ file, content }) => content['panels'].map((/** @type {any} */ panel) => ({ ...panel, file })));
  for (const { file, title, targets } of panels) {
    const queries = targets.map((/** @type {any} */ target) => ({ ...target, datasource: { type: 'prometheus', uid: 'prometheus' }, expr: filledIn(target.expr), intervalMs: 60_000, maxDataPoints: 100 }));
    const { results } = await json(`${grafana}/api/ds/query`, { method: 'POST', headers: JSON_BODY, body: JSON.stringify({ from: 'now-1h', to: 'now', queries }) });
    for (const { refId } of queries) assert.equal(results[refId]?.status, 200, `${file}: ${title}: ${JSON.stringify(results[refId])}`);
  }
  return panels.length;
}

/** Its database is in memory: the hundreds of steps that make it take minutes on a slow disk. @param {string} beside the container of Prometheus, whose network it shares, which every engine can */
async function tryBoards(beside) {
  const name = container('grafana', GRAFANA, ['--network', `container:${beside}`, '--tmpfs', '/var/lib/grafana:mode=1777', '--env', 'GF_AUTH_ANONYMOUS_ENABLED=true', '--env', 'GF_AUTH_ANONYMOUS_ORG_ROLE=Admin', '--env', 'GF_ANALYTICS_REPORTING_ENABLED=false', '--env', 'GF_ANALYTICS_CHECK_FOR_UPDATES=false', '--env', 'GF_ANALYTICS_CHECK_FOR_PLUGIN_UPDATES=false', '--env', 'GF_PLUGINS_PREINSTALL_DISABLED=true'], []);
  done(['start', name], `start ${GRAFANA}`);
  const grafana = addressOf(beside, 3000);
  await untilReady(name, `${grafana}/api/health`);
  await json(`${grafana}/api/datasources`, { method: 'POST', headers: JSON_BODY, body: JSON.stringify({ name: 'Prometheus', uid: 'prometheus', type: 'prometheus', access: 'proxy', url: 'http://127.0.0.1:9090', isDefault: true, jsonData: { timeInterval: '30s' } }) });
  for (const { uid, title, content } of readBoards()) {
    await json(`${grafana}/api/dashboards/db`, { method: 'POST', headers: JSON_BODY, body: JSON.stringify({ dashboard: content, overwrite: true }) });
    const { dashboard } = await json(`${grafana}/api/dashboards/uid/${uid}`);
    assert.deepEqual([dashboard.title, dashboard.panels.map((/** @type {any} */ one) => [one.type, one.title, one.targets?.length])], [title, content['panels'].map((/** @type {any} */ one) => [one.type, one.title, one.targets?.length])], uid);
  }
  return { grafana, said: `${readBoards().length} dashboards and asked for all ${await askPanels(grafana)} panels` };
}

try {
  mkdirSync(join(directory, 'rules'));
  copyFileSync(join(repoRoot, RULES), join(directory, 'rules', 'ameen.rules.yaml'));
  writeFileSync(join(directory, 'rules', 'prometheus.yml'), CONFIG);
  console.log(`test:observability: ${PROMETHEUS.split('@', 1)[0]} under ${engine}: ${tryAlerts()}`);

  const name = container('prometheus', PROMETHEUS, ['--publish', '127.0.0.1::9090', '--publish', '127.0.0.1::3000'], ['--config.file=/etc/prometheus/prometheus.yml', '--web.enable-otlp-receiver']);
  done(['cp', `${join(directory, 'rules')}/.`, `${name}:/etc/prometheus`], 'copy the rules');
  done(['start', name], `start ${PROMETHEUS}`);
  const at = addressOf(name, 9090);
  await untilReady(name, `${at}/-/ready`);
  // It takes figures and no traces or logs: a Collector stands between in a deployment.
  await demoTurns({ exporter: 'otlp', endpoint: `${at}/api/v1/otlp` }, async ({ modules: { telemetry } }) => {
    sendAll(telemetry.port);
    await telemetry.flush(5000);
    assert.equal(telemetry.health().lost.metrics, 0, 'Prometheus took all the figures');
  });
  console.log(`test:observability: a real server over OTLP: ${await compareNames(at)} names as expected; ${await askAll(at)}`);
  const { grafana, said } = await tryBoards(name);
  console.log(`test:observability: ${GRAFANA.split('@', 1)[0]} took ${said}`);
  // For somebody who wants to look at them.
  if (process.env['KEEP_OPEN_MS']) console.log(`open for a while: ${grafana} with Prometheus at ${at}`), await sleep(Number(process.env['KEEP_OPEN_MS']));
} finally {
  remove();
  rmSync(directory, { recursive: true, force: true, maxRetries: 5 });
}
