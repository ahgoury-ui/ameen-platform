/**
 * The guide "Write a pack", by its own steps: the example is signed, examined and served by the demo
 * with the commands that stand there, and each mistake the guide speaks of is answered as it says.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { cpSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { DEMO_TENANTS, demoTenantsIn } from '../lib/demo.mjs';
import { send } from '../lib/http-client.mjs';
import { blocksOf, guide, rowsUnder } from './guide-kit.js';
import { makeTree, repoRoot, runTool } from './helpers.js';

const ID = 'bicycle-workshop';
const TENANT = 'demo-workshop';
const TEXT = guide('write-a-pack');

/** A folder of one's own with the example in it, as the first step of the guide makes it. */
function ownFolder(t: TestContext): { readonly root: string; readonly file: (path: string) => string } {
  const root = makeTree(t, {});
  cpSync(join(repoRoot, 'docs/examples/packs', ID), join(root, 'packs', ID), { recursive: true });
  return { root, file: (path) => join(root, 'packs', ID, path) };
}

interface Demo {
  readonly api: { readonly host: string; readonly port: number };
  readonly site: number;
}
/** `npm run start:demo` with `PACKS_DIR`, without the building before it. */
async function started(t: TestContext, packs: string): Promise<Demo> {
  const environment: NodeJS.ProcessEnv = { ...process.env, APP_ENV: 'development', ROLE: 'all', HOST: '127.0.0.1', PORT: '0', STORE: 'memory', MODEL_PROVIDER: 'mock', LOG_LEVEL: 'error', PACKS_DIR: packs };
  for (const name of ['SETTINGS_PATH', 'READER_SOCKET', 'READ_WITHOUT_WALLS', 'SIGNING_KEY_REF', 'PACKS_TRUSTED_KEYS', 'MODEL_ROUTES', 'NODE_TEST_CONTEXT']) delete environment[name];
  const flags = process.execArgv.filter((flag) => !flag.startsWith('--test'));
  const child = spawn(process.execPath, [...flags, join(repoRoot, 'tools/serve.mjs'), '--demo', '--site-port', '0'], { cwd: repoRoot, env: environment, stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
  const ended = new Promise((resolve) => void child.once('exit', resolve));
  t.after(async () => {
    child.kill();
    await ended;
  });
  return Promise.race([new Promise<Demo>((resolve) => void child.once('message', (message) => resolve(message as Demo))), ended.then((code) => Promise.reject(new Error(`it did not start: ${String(code)}`)))]);
}

test('the example is signed, passes its own sets, and answers as the guide says at the demo tenant it names', { timeout: 240_000 }, async (t) => {
  const { root } = ownFolder(t);
  const signed = await runTool('sign-packs.mjs', root);
  assert.equal(signed.code, 0, signed.output);
  const examined = await runTool('run-pack-evals.mjs', root);
  assert.equal(examined.code, 0, examined.output);

  const { api, site } = await started(t, join(root, 'packs'));
  const at = { host: '127.0.0.1', port: site };
  const home = (await send(at, 'localhost', '/')).text;
  assert.match(home, new RegExp(`href="/${TENANT}"`));
  assert.doesNotMatch(home, /href="\/demo-bank"/, 'only the packs that are there have a demo tenant');
  const customer = (await send(at, 'localhost', `/token/${TENANT}`, { method: 'POST' })).text;
  const talk = async (token?: string) => {
    const signedIn = token === undefined ? {} : { token };
    const { json } = await send(api, `${TENANT}.localhost`, '/v1/disclosure', { body: {}, ...signedIn });
    assert.match(json.disclosure.text, /automated assistant of the workshop/);
    let n = 0;
    return async (input: object) => (await send(api, `${TENANT}.localhost`, '/v1/chat', { body: { sessionId: json.sessionId, idempotencyKey: `message-of-the-guide-${String((n += 1))}`, input }, ...signedIn })).json as { status: string; text: string; ui: unknown };
  };
  const say = (said: string) => ({ kind: 'text', text: said });
  const [stranger, known] = [await talk(), await talk(customer)];
  // The rows of the table in the guide, in its order. Every line that is in code there has to be in the answer.
  const expected: Readonly<Record<string, readonly [status: string, text: RegExp]>> = {
    'When are you open?': ['answered', /Saturday, open 09:00/],
    'How long is the guarantee on a repair?': ['answered', /“Guarantee” says:\nEvery repair has a guarantee of six months/],
    'is my repair RP-1002 ready': ['failed', /Sign in is required/],
    '*press "Sign in", and write it again*': ['answered', /ready to collect[\s\S]*\*{4}876$/],
    'I want to book a repair for my brakes': ['needs_input', /On which day/],
    '2030-01-22': ['needs_confirmation', /work: brakes\nday: 2030-01-22/],
    yes: ['answered', /booked/],
    'is my bike safe to ride': ['handed_off', /without seeing it[\s\S]*ask a mechanic/],
  };
  const rows = rowsUnder(TEXT, '## Step 8: sign, examine, try');
  assert.deepEqual(rows.map(([write]) => write), Object.keys(expected));
  let chat = stranger;
  let last = '';
  for (const [write = '', see = ''] of rows) {
    if (write.startsWith('*press')) chat = known;
    else last = write;
    const answer = await chat(say(last));
    const [status, words] = expected[write] as readonly [string, RegExp];
    assert.equal(answer.status, status, `${last}: ${answer.text}`);
    assert.match(answer.text, words);
    for (const [, code = ''] of see.matchAll(/`([^`]+)`/g)) assert.ok(answer.text.includes(code), `${code}: ${answer.text}`);
  }
  // Somebody who is not signed in begins no workflow, and is not left without the notice.
  const unknown = await stranger(say('can I still ride it'));
  assert.deepEqual([unknown.status, /without seeing it/.test(unknown.text), /ask a mechanic/.test(unknown.text)], ['answered', true, false], unknown.text);
  const reminded = [await known(say('remind me about my repair')), await known(say('RP-1002'))];
  assert.match(reminded.at(-1)?.text ?? '', /I will remind you tomorrow/);
});

interface Mistake {
  readonly file: string;
  readonly from: string;
  readonly to: string;
  /** Changed after it was signed. */
  readonly late?: true;
}
const ACTIONS = 'actions/workshop.json';
/** The mistakes of the table in the guide, in its order. */
const MISTAKES: readonly Mistake[] = [
  { file: 'README.md', from: 'An invented', to: 'A made-up', late: true },
  { file: ACTIONS, from: '"idempotent": true', to: '"idempotent": true, "colour": "red"' },
  { file: ACTIONS, from: '{ "en": "Opening hours" }', to: '{ "en": "Opening hours", "ar": "ساعات العمل" }' },
  { file: ACTIONS, from: '["my repair", "repair ready"]', to: '["my .* repair"]' },
  { file: ACTIONS, from: '"bind": "customer.id"', to: '"prompt": { "en": "Who are you?" }' },
  { file: ACTIONS, from: '"minStrategyLevel": "L3"', to: '"minStrategyLevel": "L2"' },
  { file: ACTIONS, from: '"confirmation": "always"', to: '"confirmation": "never"' },
  { file: ACTIONS, from: ', "approval": { "state": "approved" }', to: '' },
  { file: ACTIONS, from: '[{ "path": "/frameNumber", "strategy": "partial", "keepLast": 3 }]', to: '[]' },
  { file: ACTIONS, from: '"/frameNumber"', to: '"/frame"' },
  { file: 'agents/workshop.json', from: ', "workshop.send_reminder"', to: '' },
  { file: 'rules.json', from: '"workshop.book_repair"', to: '"workshop.book"' },
  { file: 'pack.json', from: '"format": 3', to: '"format": 2' },
  { file: 'evals/routing-open.jsonl', from: '{"id":"o-08"', to: '{"optional":true,"id":"o-08"' },
  { file: 'evals/routing.jsonl', from: '"workshop.book_repair"', to: '"workshop.get_repair"' },
];

test('each mistake of the guide is answered with the words that stand beside it there', { timeout: 240_000 }, async (t) => {
  const rows = rowsUnder(TEXT, '## What is refused, and what to do');
  assert.equal(rows.length, MISTAKES.length);
  for (const [index, { file, from, to, late }] of MISTAKES.entries()) {
    const [what = '', told = ''] = rows[index] ?? [];
    const { root, file: at } = ownFolder(t);
    if (late) await runTool('sign-packs.mjs', root);
    const before = readFileSync(at(file), 'utf8');
    assert.ok(before.includes(from), `${file}: ${from}`);
    writeFileSync(at(file), before.replace(from, to));
    if (!late) assert.equal((await runTool('sign-packs.mjs', root)).code, 0, what);
    const { code, output } = await runTool('run-pack-evals.mjs', root);
    assert.equal(code, 1, what);
    assert.ok(output.includes(told.replace(/^`|`$/g, '')), `${what}: ${output}`);
  }
});

test('the rule of the guide for a class of data of one\'s own asks for a fresh proof', async (t) => {
  const { root, file } = ownFolder(t);
  const rule = JSON.parse(blocksOf(TEXT).find(({ text, file: from }) => from === undefined && text.includes('"step_up"'))?.text ?? '') as { id: string };
  const change = (path: string, edit: (value: any) => void): void => {
    const value = JSON.parse(readFileSync(file(path), 'utf8'));
    edit(value);
    writeFileSync(file(path), JSON.stringify(value));
  };
  change(ACTIONS, ({ actions }) => (actions.find(({ id }: { id: string }) => id === 'workshop.get_repair').dataClassification = 'health'));
  const examine = async (ends: string): Promise<string> => {
    change('pack.json', (pack) => {
      pack.dataClasses = [{ id: 'health', description: 'About the health of a customer.' }];
      pack.evals = [...pack.evals.filter(({ id }: { id: string }) => id !== 'policy' && id !== 'scenarios'), { id: 'policy', kind: 'policy', threshold: 1, description: 'x' }];
    });
    writeFileSync(file('evals/policy.jsonl'), `${JSON.stringify({ id: 'p-1', query: 'is my repair RP-1002 ready', as: 'authenticated', action: 'workshop.get_repair', ends })}\n`);
    await runTool('sign-packs.mjs', root);
    const { code, output } = await runTool('run-pack-evals.mjs', root);
    assert.equal(code, 0, output);
    return output;
  };
  rmSync(file('evals/scenarios.jsonl'));
  await examine('answered');
  change('rules.json', (rules) => rules.rules.unshift(rule));
  await examine('needs_step_up');
});

test('the demo has the tenants of the packs in its folder: those that are known, and those a pack names', (t) => {
  const here = demoTenantsIn(join(repoRoot, 'packs'));
  for (const tenant of Object.keys(DEMO_TENANTS)) assert.ok(Object.hasOwn(here, tenant), tenant);
  const pack = (id: string, demoTenants: readonly unknown[]) => JSON.stringify({ id, demoTenants });
  const of = (files: Record<string, string>) => demoTenantsIn(makeTree(t, files));
  assert.deepEqual(of({ 'generic/pack.json': pack('generic', ['demo-shop']), 'vets/pack.json': pack('vets', ['demo-clinic', 'demo-vets']), 'hooks.ts': '' }), { 'demo-shop': 'generic', 'demo-clinic': 'vets', 'demo-vets': 'vets' });
  assert.throws(() => of({ 'a/pack.json': pack('a', ['demo-x']), 'b/pack.json': pack('b', ['demo-x']) }), /both a and b/);
  for (const name of ['shop', 'demo-', 'demo-A', 7]) assert.throws(() => of({ 'a/pack.json': pack('a', [name]) }), /is named demo-<name>/);
});
