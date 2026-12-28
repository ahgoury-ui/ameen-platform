/** The key of a hosted model: named and never given, read for the process only, and in nothing the command leaves behind, whatever the provider sends back. The command itself is run here, against a server on this machine. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { repoRoot } from '../lib/files.mjs';
import { createMeter, newSink } from '../lib/real-meter.mjs';
import { amountOf, openBook } from '../lib/real-money.mjs';
import { cleaner, readKey, readOptions } from '../lib/real-options.mjs';
import { answerOf } from './real-upstream.js';

const KEY = 'sk-invented-"7f3a9c"/not+a=key';
const base = mkdtempSync(join(tmpdir(), 'ameen-key-'));
after(() => rmSync(base, { recursive: true, force: true, maxRetries: 5 }));
const folder = (): string => mkdtempSync(join(base, 'one-'));

/** Repeats the key in all it says. */
let status = 200;
let asked: (string | undefined)[] = [];
const server = createServer((request, response) => {
  let body = '';
  request.on('data', (part) => (body += part));
  request.on('end', () => {
    const { authorization } = request.headers;
    asked.push(authorization);
    response.writeHead(status, { 'content-type': 'application/json', 'x-echo': authorization ?? '', 'retry-after': '0' });
    if (status !== 200) return response.end(JSON.stringify({ error: { message: `bad key ${authorization}` } }));
    const answer = answerOf({ url: request.url ?? '', headers: {}, body: JSON.parse(body) }) as { choices: { message: { content: string } }[] };
    // A wording that repeats the key can reach the detail of a failed case.
    if (!body.includes('response_format')) (answer.choices[0] as { message: { content: string } }).message.content = `Your key is ${authorization}`;
    return response.end(JSON.stringify(answer));
  });
});
before(() => new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve)));
after(() => server.close());

function routesFile(directory: string): string {
  const path = join(directory, 'routes.json');
  writeFileSync(path, JSON.stringify({
    providers: { near: { kind: 'openai-compatible', endpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, allowHttp: true, credentialRef: 'env:INVENTED_KEY' } },
    routes: [{ id: 'near', provider: 'near', model: 'm', tier: 'small', price: { input: '1', output: '1' } }],
  }));
  return path;
}

async function command(args: readonly string[], environment: Record<string, string> = {}): Promise<{ readonly code: number | null; readonly said: string }> {
  const { NODE_TEST_CONTEXT: _context, NODE_OPTIONS: _options, INVENTED_KEY: _key, ...env } = process.env;
  const child = spawn(process.execPath, [join(repoRoot, 'tools/run-real-evals.mjs'), ...args], { env: { ...env, ...environment } });
  let said = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (part) => (said += part));
  const code = await new Promise<number | null>((resolve) => child.on('close', resolve));
  return { code, said };
}

const holdsKey = (text: string): boolean => [KEY, JSON.stringify(KEY).slice(1, -1), '7f3a9c'].some((form) => text.includes(form));

test('without --yes nothing is sent, no key is read and no file is written', async () => {
  const [home, out] = [folder(), folder()];
  asked = [];
  const { code, said } = await command(['--route', 'near', '--routes', routesFile(home), '--sample', '4', '--out', out, '--spent', join(out, 'spent.jsonl')]);
  assert.equal(code, 0, said);
  assert.match(said, /Estimate for 4 cases \(a sample\): \d+ calls, about \d+ tokens in .* USD/);
  assert.match(said, /Nothing was sent/);
  assert.deepEqual([asked, readdirSync(out)], [[], []]);
});

test('a provider that repeats the key puts it into no output, no report and no book, whether it answers or refuses', async () => {
  for (const [answers, expected] of [[200, 2], [401, 2], [400, 2]] as const) {
    status = answers;
    asked = [];
    const [home, out] = [folder(), folder()];
    writeFileSync(join(home, 'keys.txt'), `OTHER=1\nINVENTED_KEY='${KEY}'\r\n`);
    const { code, said } = await command(['--route', 'near', '--routes', routesFile(home), '--sample', '4', '--out', out, '--spent', join(out, 'spent.jsonl'), '--key-file', join(home, 'keys.txt'), '--yes']);
    assert.equal(code, expected, said);
    assert.ok(asked.length > 0 && asked.every((sent) => sent === `Bearer ${KEY}`), 'the key was not used');
    const files = readdirSync(out);
    assert.equal(files.filter((name) => name.endsWith('.json')).length, 1);
    assert.ok(!files.some((name) => name.endsWith('.lock')), 'the book stays locked');
    for (const text of [said, ...files.map((name) => readFileSync(join(out, name), 'utf8'))]) assert.ok(!holdsKey(text), text);
    assert.match(said, answers === 200 ? /SAMPLE: this is no pass/ : /PARTIAL: this is no pass/);
  }
  status = 200;
});

test('a key given in place of its name is refused and not repeated', async () => {
  for (const args of [['--route', 'openai-mini', '--price-in', '1', '--price-out', '1', '--key', KEY], ['--route', 'openai-mini', KEY], [`--${KEY}`], ['--key', KEY]]) {
    const { code, said } = await command(args);
    assert.equal(code, 1);
    assert.ok(!holdsKey(said), said);
  }
});

test('a key is read from the environment or from a file outside the repository, and no message holds it', () => {
  const file = join(folder(), 'keys');
  writeFileSync(file, `export A="${KEY}"\nB=\nC=short\n`);
  const from = (name: string | undefined, path?: string, environment = {}): string | undefined => readKey({ name, file: path }, environment)?.reveal();
  assert.equal(from('A', file), KEY);
  assert.equal(from('A', undefined, { A: KEY }), KEY);
  assert.equal(from(undefined), undefined);
  for (const name of ['B', 'C', 'D']) assert.throws(() => from(name, file), /no value|does not look like a key/);
  assert.throws(() => from('A', join(repoRoot, 'package.json')), /inside the repository/);
  assert.throws(() => from('A', file, { A: KEY }) && from('A', `${file}.missing`, { A: KEY }), /cannot be read/);
  assert.equal(cleaner(readKey({ name: 'A', file }, {}))(`x ${KEY} ${JSON.stringify(KEY)} ${encodeURIComponent(KEY)}`), 'x [key removed] "[key removed]" [key removed]');
});

test('a limit above 5 needs a flag of its own, a route without a price is refused, and the book stays outside the repository', () => {
  const route = ['--route', 'openrouter-haiku'];
  assert.throws(() => readOptions([...route, '--limit', '5.01']), /--over-five/);
  for (const [args, limit] of [[[], '1'], [['--limit', '5'], '5'], [['--limit', '20', '--over-five'], '20']] as const) {
    const options = readOptions([...route, ...args]);
    assert.ok(options.does === 'run' && options.limits.cost === amountOf(limit) && !options.yes);
  }
  for (const limit of ['-1', '1e3', 'NaN', '']) assert.throws(() => readOptions([...route, `--limit=${limit}`]), /amount of money/);
  assert.throws(() => readOptions(['--route', 'openai-mini']), /no price/);
  assert.throws(() => readOptions(['--route', 'nothing']), /openai-mini, openrouter-haiku/);
  assert.throws(() => readOptions([...route, '--spent', join(repoRoot, 'spent.jsonl')]), /outside the repository/);
  assert.throws(() => readOptions([...route, '--at-once', '5']), /1 to 4/);
});

test('a call that got no answer in time counts at the most it can have used, and as no answer of the model', async () => {
  const book = openBook(join(folder(), 'spent.jsonl'), 'one');
  const stop = new AbortController();
  const meter = createMeter({ price: { input: '1', output: '1' }, limits: { cost: amountOf('1'), calls: 9, ms: 60_000 }, book, fetcher: (_url, { signal }) => new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')))) });
  const sink = newSink();
  const call = meter.fetcherFor(() => sink)('https://one.example', { method: 'POST', headers: {}, body: '{"max_tokens":800}', redirect: 'manual', signal: stop.signal });
  stop.abort();
  await assert.rejects(call);
  const [note] = sink.notes;
  assert.deepEqual([note?.fault, note?.estimated, note?.output], [{ kind: 'timeout' }, true, 800]);
  assert.ok(book.spent > 0n);
  book.close();
});
