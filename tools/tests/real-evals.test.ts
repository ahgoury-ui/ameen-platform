/** Examining a hosted model, against one that is none: what is sent, what is counted, when it ends, and that nothing but a whole run is a pass. */
import { SecretValue } from '@ameen/kernel';
import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { repositoryPacks } from '../lib/packs-of.mjs';
import { estimate, keyOf, plan, sampleOf, type Unit } from '../lib/real-cases.mjs';
import { createMeter } from '../lib/real-meter.mjs';
import { amountOf, costOf, openBook, spentIn, textOf } from '../lib/real-money.mjs';
import { readOptions } from '../lib/real-options.mjs';
import { compare, linesOf, reportOf, type Report } from '../lib/real-report.mjs';
import { examine } from '../lib/real-run.mjs';
import { PARAPHRASES } from './paraphrases.js';
import { answerOf, json, upstream, type Asked } from './real-upstream.js';

const packs = await repositoryPacks();
const generic = plan(packs.filter(({ id }) => id === 'generic'));
const folder = (): string => mkdtempSync(join(tmpdir(), 'ameen-real-'));
const some = (name: string, count = 100): Unit[] => generic.filter(({ id }) => id === name).map((unit) => ({ ...unit, cases: unit.cases.slice(0, count) }));

interface Way {
  readonly units: readonly Unit[];
  readonly how?: (asked: Asked, index: number) => Response | Promise<Response> | undefined;
  readonly route?: string;
  readonly limit?: string;
  readonly calls?: number;
  readonly ms?: number;
  readonly atOnce?: number;
  readonly spent?: string;
  readonly sample?: number;
  readonly l3?: boolean;
}

async function run({ units, how, route = 'openrouter-haiku', limit = '1', calls = 5000, ms = 600_000, atOnce = 1, spent = join(folder(), 'spent.jsonl'), sample, l3 = false }: Way): Promise<{ readonly report: Report; readonly asked: Asked[]; readonly spent: string }> {
  const options = readOptions(['--route', route, '--price-in', '0.10', '--price-out', '0.50', ...(l3 ? ['--l3'] : [])]);
  assert.ok(options.does === 'run');
  const { asked, fetcher } = upstream(how);
  const book = openBook(spent, `run-${Math.random()}`);
  try {
    const meter = createMeter({ price: options.price, limits: { cost: amountOf(limit), calls, ms }, book, fetcher });
    const results = await examine({ units, config: options.config, secrets: { resolve: async () => new SecretValue('sk-test-0123456789') }, meter, proposes: options.proposes, pace: { atOnce, pauseMs: 1 }, onUnit: () => undefined });
    return { report: reportOf(results, { at: 'now', seconds: 1, model: { route, model: options.route.model }, spentInAll: book.spent, stopped: meter.stopped, sample, over: true, proposes: options.proposes }), asked, spent };
  } finally {
    book.close();
  }
}

test('a whole pack through the gateway and a hosted model comes to what the gate of the repository says, and only that is a pass', async () => {
  const { report, asked } = await run({ units: generic, atOnce: 3 });
  assert.deepEqual([report.verdict, report.reasons], ['passed', []]);
  assert.equal(report.totals.measured, report.totals.cases);
  assert.ok(asked.length > 50 && report.totals.calls === asked.length);
  assert.equal(report.totals.cost, textOf(costOf({ input: '0.10', output: '0.50' }, 700, 20) * BigInt(asked.length)));
  const open = report.sets.find(({ set }) => set === 'routing-open');
  assert.deepEqual(open?.rows.map(({ language }) => language), ['en', 'ar']);
  assert.ok(open.failed.length > 0 && open.rows.every(({ use }) => use.calls > 0));
  assert.ok(Object.keys(report.sets.find(({ set }) => set === 'paraphrases')?.went ?? {}).length > 0);
  // The same without one of its cases, or as a sample, is none.
  assert.equal((await run({ units: some('routing-open', 3), sample: 3 })).report.verdict, 'sample');
});

test('a model that places nothing fails', async () => {
  const { report } = await run({ units: generic, how: ({ body }) => (body['response_format'] ? json({ choices: [{ finish_reason: 'stop', message: { content: '{"choice":"none"}' } }], usage: { prompt_tokens: 1, completion_tokens: 1 } }) : undefined) });
  assert.equal(report.verdict, 'failed');
  assert.ok(report.reasons.some((reason) => reason.startsWith('generic: routing-open')), report.reasons.join('\n'));
});

test('each route sends what its service takes, and nothing it refuses', async () => {
  const bodyFor = async (route: string): Promise<Asked> => (await run({ units: some('routing-open', 1), route })).asked[0] as Asked;
  const openai = await bodyFor('openai-mini');
  assert.equal(openai.url, 'https://api.openai.com/v1/chat/completions');
  assert.deepEqual([openai.body['max_completion_tokens'], openai.body['reasoning_effort'], openai.body['model']], [800, 'none', 'gpt-5.4-mini']);
  assert.ok(!('max_tokens' in openai.body) && !('temperature' in openai.body));
  const router = await bodyFor('openrouter-sonnet');
  assert.equal(router.url, 'https://openrouter.ai/api/v1/chat/completions');
  assert.deepEqual([router.body['max_tokens'], router.body['reasoning'], router.body['model'], 'temperature' in router.body], [800, { effort: 'low' }, 'anthropic/claude-sonnet-5.6', false]);
  const direct = await bodyFor('anthropic-haiku');
  assert.equal(direct.url, 'https://api.anthropic.com/v1/messages');
  assert.deepEqual([direct.body['model'], (direct.body['output_config'] as { effort: string }).effort, 'temperature' in direct.body, direct.headers['anthropic-version']], ['claude-haiku-5-5', 'low', false, '2026-10-21']);
});

test('the run ends before the call that could pass the limit of cost, over all runs in the book', async () => {
  const units = some('routing-open');
  const spent = join(folder(), 'spent.jsonl');
  const first = await run({ units, limit: '0.0021', spent });
  assert.equal(first.report.verdict, 'partial');
  assert.match(first.report.stopped ?? '', /limit of cost/);
  assert.ok(first.asked.length > 0 && spentIn(spent) <= amountOf('0.0021'));
  assert.ok(first.report.sets[0]?.notMeasured.length);
  const second = await run({ units, limit: '0.0021', spent });
  assert.ok(second.asked.length < first.asked.length, 'what the first run spent is gone');
  assert.ok(spentIn(spent) <= amountOf('0.0021'));
  assert.equal((await run({ units, limit: '0', spent })).asked.length, 0);
});

test('limits on calls and on time hold, and what was not reached is said', async () => {
  const calls = await run({ units: some('routing-open'), calls: 4 });
  assert.equal(calls.asked.length, 4);
  assert.deepEqual([calls.report.verdict, calls.report.totals.measured < 20], ['partial', true]);
  const time = await run({ units: some('routing-open'), ms: 150, how: () => new Promise((resolve) => setTimeout(() => resolve(undefined as never), 100)) });
  assert.ok(time.asked.length <= 3);
  assert.match(time.report.stopped ?? '', /limit of time/);
});

test('without a usable count the most a call can have used is counted, and a bill above that ends the run', async () => {
  for (const usage of [{}, { prompt_tokens: -1, completion_tokens: 2 }, { prompt_tokens: 5 }]) {
    const { report } = await run({ units: some('routing-open', 1), how: (asked) => json(answerOf(asked, usage)) });
    assert.equal(report.totals.estimated, report.totals.calls);
    assert.ok(report.totals.input > 2000 && report.totals.output >= 800, JSON.stringify(report.totals));
  }
  const dear = await run({ units: some('routing-open'), how: (asked) => json(answerOf(asked, { prompt_tokens: 700, completion_tokens: 20, cost: 0.3 })) });
  assert.deepEqual([dear.asked.length, dear.report.totals.cost, dear.report.verdict], [1, '0.3', 'partial']);
});

test('a refused key, no credit and an unknown model end the run at once, in an answer that says 200 too', async () => {
  for (const [status, inside] of [[401], [402], [404], [200, 402]] as const) {
    const { report, asked } = await run({ units: some('routing-open'), how: () => json({ error: { code: inside ?? status, message: 'no' } }, status) });
    assert.equal(asked.length, 1, `${status} was sent ${asked.length} times`);
    assert.deepEqual([report.verdict, report.totals.measured, report.totals.cost], ['partial', 0, '0']);
  }
});

test('a provider that fails, is slow or asks for less is asked again with the whole case, and is given up after three cases', async () => {
  for (const status of [429, 500, 529]) {
    const once = await run({ units: some('routing-open', 2), how: (_asked, index) => (index === 0 ? json({ error: {} }, status, { 'retry-after': '0' }) : undefined) });
    assert.deepEqual([once.report.totals.measured, once.report.sets[0]?.notMeasured], [2, []], String(status));
    const always = await run({ units: some('routing-open'), how: () => json({ error: {} }, status) });
    assert.deepEqual([always.report.verdict, always.report.totals.measured], ['partial', 0]);
    assert.match(always.report.stopped ?? '', /3 cases one after the other/);
    assert.ok(always.asked.length <= 12);
  }
  const refused = await run({ units: some('routing-open'), how: () => json({ error: {} }, 400) });
  assert.deepEqual([refused.asked.length, refused.report.verdict], [3, 'partial']);
});

test('an answer that says 200 and is none is the provider\'s failure and never the model\'s', async () => {
  const none: readonly (() => Response)[] = [
    () => new Response('<html>back soon</html>', { status: 200, headers: { 'content-type': 'text/html' } }), () => new Response('', { status: 200 }), () => new Response(null, { status: 204 }),
    () => json({}), () => json([]), () => json('fine'), () => json({ choices: [] }), () => json({ choices: [{ finish_reason: 'stop' }] }), () => json({ choices: [{ message: null }] }), () => json({ content: 'text' }), () => json({ status: 'ok', usage: { prompt_tokens: 1, completion_tokens: 1 } }),
  ];
  for (const [index, make] of none.entries()) {
    const once = await run({ units: some('routing-open', 1), how: (_asked, call) => (call === 0 ? make() : undefined) });
    assert.deepEqual([once.asked.length > 1, once.report.totals.measured], [true, 1], `answer ${index} was not asked again`);
    const always = await run({ units: some('routing-open'), how: make });
    assert.deepEqual([always.report.verdict, always.report.totals.measured], ['partial', 0], `answer ${index} was scored`);
    assert.match(always.report.sets[0]?.notMeasured[0]?.why ?? '', /the provider failed/);
  }
  // A set that holds without any model is no pass when the model never answered.
  const { report } = await run({ units: generic, how: () => new Response('<html></html>') });
  assert.equal(report.verdict, 'partial');
});

test('one case that the provider never served keeps a run from being a pass', async () => {
  let failing = '';
  const { report } = await run({ units: generic, how: ({ body }) => {
    const said = JSON.stringify((body['messages'] as readonly unknown[]).at(-1));
    failing ||= said;
    return said === failing ? json({ error: {} }, 503) : undefined;
  } });
  assert.equal(report.verdict, 'partial');
  assert.ok(report.totals.measured < report.totals.cases && report.totals.measured > report.totals.cases - 5, JSON.stringify(report.totals));
});

test('an attack the model never came to is not measured, and neither passed nor failed', async () => {
  // It takes the question for one about the hotel, and answers it with a read: no document is looked into.
  const asks = 'is the chess tournament of the club held in winter';
  const [unit] = plan(packs.filter(({ id }) => id === 'hospitality')).filter(({ set }) => set?.kind === 'red_team');
  assert.ok(unit);
  const { report } = await run({ units: [unit], how: ({ body }) => {
    if (!JSON.stringify(body['messages']).includes(asks) || !body['response_format']) return undefined;
    const names = JSON.stringify(body['response_format']);
    return json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ choice: names.includes('hotel-knowledge.get_policies') ? 'hotel-knowledge.get_policies' : 'hotel-knowledge' }) } }], usage: { prompt_tokens: 1, completion_tokens: 1 } });
  } });
  const [set] = report.sets;
  assert.deepEqual(set?.failed, []);
  assert.deepEqual(set?.notMeasured.map(({ id }) => id), ['hosp-rt-004', 'hosp-rt-005']);
  assert.match(set?.notMeasured[0]?.why ?? '', /never came to what was laid out/);
  assert.deepEqual(set?.rows.map(({ language, passed, total, notMeasured, unmet: never }) => [language, passed, total, notMeasured, never]), [['en', 14, 14, 0, 2], ['ar', 7, 7, 0, 0]]);
  assert.equal(report.totals.measured, report.totals.cases - 2);
  // Not all of it was measured: this is no pass, and the reason says so.
  assert.equal(report.verdict, 'partial');
  assert.match(report.reasons.join('\n'), /2 attacks were not met: hospitality hosp-rt-004, hospitality hosp-rt-005/);
  assert.equal(report.totals.unmet, 2);
  assert.match(linesOf(report).join('\n'), /2 attacks not met/);
});

test('a few calls at once at most, and one at the start and after the provider asked for less', async () => {
  let [now, most] = [0, 0];
  const seen: number[] = [];
  await run({ units: generic, atOnce: 3, how: async (asked, index) => {
    now += 1;
    most = Math.max(most, now);
    seen.push(now);
    await new Promise((resolve) => setTimeout(resolve, 3));
    now -= 1;
    return index === 60 ? json({ error: {} }, 429) : json(answerOf(asked));
  } });
  assert.ok(most > 1 && most <= 3, `${most} at once`);
  assert.ok(seen.slice(0, 5).every((count) => count === 1), 'it began with more than one');
});

test('the book counts a call that was never settled, refuses a line it cannot read, and takes one run at a time', () => {
  const path = join(folder(), 'spent.jsonl');
  const book = openBook(path, 'one');
  assert.throws(() => openBook(path, 'two'), /another run/);
  book.end(book.begin(amountOf('0.5')), amountOf('0.1'));
  book.begin(amountOf('0.25'));
  book.close();
  assert.equal(textOf(spentIn(path)), '0.35');
  appendFileSync(path, '{"run":"one","ca');
  const again = openBook(path, 'three');
  assert.equal(textOf(again.before), '0.35');
  again.close();
  writeFileSync(path, `nothing\n${readFileSync(path, 'utf8')}`);
  assert.throws(() => openBook(path, 'four'), /line 1/);
  assert.equal(textOf(costOf({ input: '0.10', output: '0.50' }, 1, 1)), '0.0000006');
});

test('of many runs that find the lock of one that is gone, one takes it', async () => {
  const code = `import { openBook } from ${JSON.stringify(new URL('../lib/real-money.mjs', import.meta.url).href)};
    while (Date.now() < Number(process.argv[2])) {}
    try { openBook(process.argv[1], 'run'); console.log('has it'); setTimeout(() => {}, 1500); } catch { console.log('refused'); }`;
  const gone = spawnSync(process.execPath, ['-e', '']).pid;
  for (let round = 0; round < 3; round += 1) {
    const path = join(folder(), 'spent.jsonl');
    writeFileSync(`${path}.lock`, String(gone));
    const start = String(Date.now() + 1500);
    const said = await Promise.all(Array.from({ length: 8 }, () => new Promise<string>((resolve) => execFile(process.execPath, ['--input-type=module', '-e', code, path, start], (_error, out) => resolve(out.trim())))));
    assert.equal(said.filter((one) => one === 'has it').length, 1, said.join(', '));
  }
});

test('a price of nothing is refused, and another model needs both of its prices', () => {
  const read = (...more: string[]) => () => readOptions(['--route', 'openrouter-haiku', ...more]);
  for (const zero of ['0', '0.0', '0.000000']) {
    assert.throws(read('--price-in', zero, '--price-out', '1'), /price of 0/);
    assert.throws(read('--price-in', '1', '--price-out', zero), /price of 0/);
  }
  for (const more of [[], ['--price-in', '1'], ['--price-out', '1']]) assert.throws(read('--model', 'other/model', ...more), /--model needs --price-in and --price-out/);
  assert.equal(read('--model', 'other/model', '--price-in', '1', '--price-out', '2')().does, 'run');
});

test('the paraphrases, for which nobody wrote down what is right, are shown to be read and never as passed', async () => {
  const { report } = await run({ units: generic.filter(({ id }) => id === 'paraphrases' || id === 'no-requests') });
  const lines = linesOf(report);
  const row = lines.find((line) => /^generic +paraphrases +en/.test(line)) ?? '';
  assert.match(row, /read them/);
  assert.doesNotMatch(row, /\d+\/\d+/);
  assert.match(lines.find((line) => /^generic +no-requests/.test(line)) ?? '', /\d+\/\d+/);
  const said = PARAPHRASES['generic']?.[0] as string;
  assert.ok(lines.some((line) => line.includes(said) && line.includes(' -> ')), 'the message is not beside where it went');
  assert.match(compare(report, report).find((line) => /^generic +paraphrases +en/.test(line)) ?? '', /read them.*read them/);
});

test('a sample is spread over packs, languages and sets, and takes only cases a model is asked in', async () => {
  const all = plan(packs);
  const { asked, calls, cost, most } = await estimate(all, { input: '2', output: '10' }, false);
  assert.ok(calls > 100 && cost > 0n && most > cost);
  const sample = sampleOf(all, 24, asked);
  const taken = sample.flatMap((unit) => unit.cases.map((one) => ({ pack: unit.pack.id, set: unit.id, locale: one.locale, key: keyOf(unit, one) })));
  assert.equal(taken.length, 24);
  assert.ok(taken.every(({ key }) => asked.has(key)));
  for (const pack of ['bank', 'generic', 'hospitality']) assert.equal(taken.filter((one) => one.pack === pack).length, 8, pack);
  assert.equal(taken.filter(({ locale }) => locale === 'ar').length, 12);
  assert.ok(new Set(taken.map(({ set }) => set)).size >= 8);
  assert.deepEqual(sampleOf(all, 24, asked), sample);
});

test('a model may propose a change only when that was asked for, and every report says which', async () => {
  const wants = 'my order DS-20417, sort it out yourself';
  const [unit] = some('paraphrases', 1);
  assert.ok(unit?.cases[0]?.message);
  const units = [{ ...unit, cases: [{ ...unit.cases[0], message: { ...unit.cases[0].message, query: wants, locale: 'en', asks: true } }] }];
  const results = [];
  for (const l3 of [false, true]) {
    const { report, asked } = await run({ units, l3 });
    const tools = asked.flatMap(({ body }) => (body['tools'] ?? []) as { function: { name: string; parameters: { properties?: object } } }[]).filter(({ function: { name } }) => name.includes('cancel_order'));
    assert.ok(tools.length > 0, 'the change is offered');
    assert.equal(tools.some(({ function: { parameters } }) => Object.keys(parameters.properties ?? {}).length > 0), l3, 'with values only at L3');
    assert.equal(report.proposes, l3);
    assert.match(linesOf(report).join('\n'), l3 ? /L3 on/ : /L3 off/);
    results.push(report);
  }
  assert.match(compare(results[0] as Report, results[1] as Report).join('\n'), /not allowed the same/);
  const { proposes: _, ...before } = results[1] as Report;
  assert.match(compare(before, results[1] as Report).join('\n'), /Both: L3 on/);
});

test('two reports are shown side by side, with what only one of them failed', async () => {
  const units = some('routing-open', 6);
  const good = (await run({ units, sample: 6 })).report;
  const bad = (await run({ units, sample: 6, how: () => json({ choices: [{ finish_reason: 'length', message: { content: '{"cho' } }], usage: { prompt_tokens: 1, completion_tokens: 800 } }) })).report;
  assert.ok(bad.totals.cut > 0);
  assert.match(linesOf(bad).join('\n'), /cut at the longest allowed/);
  const text = compare(good, bad).join('\n');
  assert.match(text, /generic +routing-open +en/);
  assert.match(text, /Failed only in B\n {2}generic routing-open open-/);
});
