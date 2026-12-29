/** Alerts, dashboards and runbooks against what the platform sends, writes in its log and shows. What Prometheus and Grafana think of them is asked by tools/test-observability.mjs. */
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { TELEMETRY_METRICS } from '@ameen/kernel';
import { en } from '../../apps/console/src/texts/en.js';
import { ALERT_CASES } from '../lib/alert-cases.mjs';
import { repoRoot, sourceFiles } from './observability-kit.js';
import { queriesOf, readBoards, readRules, type Rule } from '../lib/observability.mjs';
import { namesIn, prometheusNames, strangeIn } from '../lib/prometheus-names.mjs';
import { place } from './shell-place.js';

const BOOKS = 'docs/runbooks';
const read = (path: string): string => readFileSync(join(repoRoot, path), 'utf8').replaceAll('\r\n', '\n');
const books = new Map(readdirSync(join(repoRoot, BOOKS)).filter((name) => name.endsWith('.md')).map((name) => [name, read(`${BOOKS}/${name}`)]));
const rules: readonly Rule[] = readRules().flatMap((group) => group.rules);
const alerts = rules.filter(({ alert }) => alert !== undefined);
/** What the rules themselves make, with the labels it has. */
const made = new Map<string, readonly string[]>();
for (const { record, expr, labels = {} } of rules) if (record !== undefined) made.set(record, [...Object.keys(labels), ...new Set(namesIn(expr).grouped)]);

const blocksOf = (text: string, kind: string): string[] => [...text.matchAll(/^```(\w*)\n([^]*?)^```$/gm)].flatMap(([, is, block = '']) => (is === kind ? [block] : []));

test('a name, a label or a value that the platform does not send is found out', () => {
  const none: ReadonlyMap<string, readonly string[]> = new Map();
  assert.deepEqual(strangeIn('sum by (ameen_channel) (rate(ameen_turns_total{ameen_turn_status=~"failed|refused"}[5m])) > 1 and time() > 3', none), []);
  for (const [expr, found] of [
    ['rate(ameen_turn_total[5m])', 'ameen_turn_total is no metric of the platform'],
    ['ameen_turns_total{ameen_status="failed"}', 'ameen_turns_total has no label ameen_status'],
    ['ameen_turns_total{ameen_turn_status="broken"}', 'ameen_turn_status is never broken'],
    ['ameen_turns_total{ameen_turn_status=~"failed|broken"}', 'ameen_turn_status is never broken'],
    ['sum by (customer) (ameen_turns_total)', 'it groups by customer, which nothing in it has'],
    ['gen_ai_invoke_agent_duration_bucket{le="1"}', 'gen_ai_invoke_agent_duration_bucket is no metric of the platform'],
    ['vector(1)', 'it names no metric'],
  ] as const) assert.deepEqual(strangeIn(expr, none).filter((one) => !one.includes('has no label le')), [found]);
  assert.equal(new Set([...prometheusNames().values()].map(({ metric }) => metric)).size, Object.keys(TELEMETRY_METRICS).length);
});

test('every rule and every dashboard names what the platform sends, and the buckets it has', () => {
  const queries = [...rules.map(({ record, alert, expr }) => [record ?? alert ?? '', expr] as const), ...readBoards().flatMap((board) => queriesOf(board).map((expr) => [board.file, expr] as const)), ...[...books].flatMap(([name, text]) => blocksOf(text, 'promql').map((expr) => [name, expr] as const))];
  assert.ok(queries.length > 70, `${queries.length}`);
  const buckets = new Set(TELEMETRY_METRICS['gen_ai.invoke_agent.duration'].buckets.map(String));
  for (const [where, expr] of queries) {
    if (!expr.startsWith('vector(')) assert.deepEqual(strangeIn(expr, made), [], `${where}: ${expr}`);
    for (const { name, matchers } of namesIn(expr).metrics) for (const { label, value } of matchers) {
      if (label === 'le') assert.ok(name.startsWith('gen_ai_invoke_agent') && buckets.has(value), `${where}: le ${value}`);
      if (label === 'objective') assert.ok(rules.some(({ labels }) => labels?.['objective'] === value), `${where}: ${value}`);
    }
  }
});

test('every incident the server counts has an alert, and an alert names no other', () => {
  const counters = [...(/export interface Counters \{([^]*?)\n\}/.exec(read('packages/server/src/monitor.ts'))?.[1] ?? '').matchAll(/readonly (\w+): number;/g)].map(([, name]) => name);
  const named = alerts.flatMap(({ expr }) => namesIn(expr).metrics.flatMap(({ matchers }) => matchers.filter(({ label }) => label === 'ameen_incident').flatMap(({ value }) => value.split('|'))));
  // Unfinished writes go up and down and have a figure of their own.
  assert.deepEqual([...named, 'unfinishedWrites'].sort(), [...counters].sort());
});

test('every alert has a day on which it fires and one on which it does not, says how urgent it is, and leads to a runbook that is about it', () => {
  assert.deepEqual(alerts.map(({ alert }) => alert).sort(), Object.keys(ALERT_CASES).sort());
  for (const { alert = '', labels, annotations } of alerts) {
    const { fires, quiet } = ALERT_CASES[alert] as (typeof ALERT_CASES)[string];
    assert.ok((fires.fires?.length ?? 0) > 0 && quiet.fires === undefined, alert);
    for (const series of [fires, quiet].flatMap((day) => Object.keys(day.series))) assert.deepEqual(strangeIn(series, made), [], `${alert}: ${series}`);
    assert.ok(['page', 'ticket'].includes(labels?.['severity'] ?? ''), alert);
    assert.ok((annotations?.['summary'] ?? '').length > 20, alert);
    const book = books.get((annotations?.['runbook'] ?? '').replace(`${BOOKS}/`, ''));
    assert.ok(book?.split('\n').some((line) => line.startsWith('**Alert') && line.includes(`\`${alert}\``)), `${alert}: ${annotations?.['runbook']}`);
    const [name] = (annotations?.['runbook'] ?? '').split('/').slice(-1);
    assert.ok((books.get('README.md') ?? '').split('\n').some((line) => line.includes(`\`${alert}\``) && line.includes(`(${name})`)), `${alert} is not on the list`);
  }
  const reached = new Set(alerts.map(({ annotations }) => annotations?.['runbook']));
  for (const name of books.keys()) if (name !== 'README.md') assert.ok(reached.has(`${BOOKS}/${name}`), `no alert leads to ${name}`);
});

test('a dashboard has its panels beside each other, each with a title and a unit, and never two scales', () => {
  const boards = readBoards();
  assert.deepEqual(boards.map(({ uid, file }) => `${uid}.json` === file), boards.map(() => true));
  for (const { file, content } of boards) {
    const taken = new Set<string>();
    for (const { title, type, gridPos: { x, y, w, h }, fieldConfig, targets, id } of content['panels']) {
      assert.ok(title.length > 3 && targets.length > 0 && Number.isInteger(id) && x + w <= 24, `${file}: ${title}`);
      assert.ok(type === 'table' || typeof fieldConfig.defaults.unit === 'string', `${file}: ${title}`);
      // Longer ones are cut off in a panel of a quarter.
      assert.ok(w > 6 || title.length <= 32, `${file}: ${title} is too long`);
      for (const { instant, range } of targets) assert.ok(typeof instant === 'boolean' && range === !instant, `${file}: ${title} is asked once or over time`);
      if (type === 'timeseries') assert.ok(!JSON.stringify(fieldConfig).includes('axisPlacement'), `${file}: ${title}`);
      for (let column = x; column < x + w; column += 1) for (let row = y; row < y + h; row += 1) {
        assert.ok(!taken.has(`${column}/${row}`), `${file}: ${title} lies on another`);
        taken.add(`${column}/${row}`);
      }
    }
  }
});

test('a runbook says what customers notice, and names lines of the log, reasons, screens and pages that are there', () => {
  const sources = sourceFiles().map((file) => readFileSync(file, 'utf8')).join('\n');
  const screens = new Set<string>(Object.values(en));
  for (const [name, text] of books) {
    for (const [, path = ''] of text.matchAll(/\]\(([^)#]+)(?:#[^)]*)?\)/g)) assert.doesNotThrow(() => read(join(BOOKS, path)), `${name}: ${path}`);
    for (const [, event = ''] of text.matchAll(/"event":"([a-z_.]+)/g)) assert.ok(sources.includes(`'${event}${/[._]$/.test(event) || event === 'server.start' ? '' : "'"}`), `${name}: nothing writes ${event}`);
    if (name === 'README.md') continue;
    for (const part of ['**Customers notice:**', '\n## Look\n', '\n## Do\n', '\n## Over\n']) assert.ok(text.includes(part), `${name}: ${part}`);
    assert.ok(text.split('\n').length <= 75, `${name} is too long for a night`);
    for (const [, screen = ''] of text.matchAll(/(?:onsole[^.|*]*[,:] |switch on )\*\*([^*]+)\*\*/g)) assert.ok(screens.has(screen), `${name}: there is no screen ${screen}`);
    for (const [, cell = ''] of text.matchAll(/^\| ([^|]+) \|/gm)) for (const [, code = ''] of cell.matchAll(/`([a-zA-Z_0-9]+)`/g)) {
      const written = code.replace(/^(answered_|status_)\d+$/, '$1');
      assert.ok(written !== code ? sources.includes(`\`${written}\${`) : new RegExp(`['"\`]${code}['"\`]|\\b${code}: `).test(sources), `${name}: nothing gives the reason ${code}`);
    }
  }
});

test('the commands of the runbooks run as they are written, and find the lines they are about', (t) => {
  const { program, run } = place(t);
  const readme = books.get('README.md') ?? '';
  const ways = blocksOf(readme, '');
  assert.equal(ways.length, 3);
  const line = (event: string, more: object = {}): string => JSON.stringify({ at: '2026-12-29T01:02:03.000Z', level: 'error', service: 'ameen', event, ...more });
  const events = [...books.values()].flatMap((text) => [...text.matchAll(/"event":"([a-z_.]+)/g)].map(([, event = '']) => event));
  const lines = [line('http.request', { requestId: 'other' }), ...events.map((event) => line(event, { said: 'found' }))].map((one) => `echo '${one}'`).join('\n');
  // Each notes how it was asked, and gives a log that holds one of every line.
  for (const name of ['kubectl', 'docker', 'journalctl', 'systemctl', 'npm']) program(name, `echo "${name} $*" >> asked\n${lines}`);
  for (const way of ways) for (const [name, text] of books) {
    if (name === 'README.md') continue;
    for (const block of blocksOf(text, '')) for (const command of block.trim().split('\n')) {
      const { status, said } = run(`set -e\n${way}\n${command}`);
      assert.equal(status, 0, `${name}: ${command}: ${said}`);
      const [, wanted] = /log '([^']+)'/.exec(command) ?? [];
      if (wanted !== undefined) assert.ok(said.includes(wanted) && said.includes('found') && !said.includes('requestId'), `${name}: ${command}: ${said}`);
    }
  }
  const longer = run(`${ways[0]}\nSINCE=6h log server.alert; cat asked | grep -c -- '--since=6h'`);
  assert.ok(Number(longer.last) >= 1, longer.said);
  // What is checked with a program of ours is a script that is there.
  const scripts = (JSON.parse(read('package.json')) as { scripts: Record<string, string> }).scripts;
  for (const [name, text] of books) for (const [, script = ''] of text.matchAll(/npm run ([\w:]+)/g)) assert.ok(Object.hasOwn(scripts, script), `${name}: ${script}`);
});
