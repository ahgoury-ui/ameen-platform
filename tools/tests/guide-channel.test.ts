/**
 * The guide "Write a channel": its example holds the conversation that every channel has to hold,
 * word for word as on the web, and what the guide says about signatures, sign-in, consent, personal
 * data and limits.
 */
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { SecretValue, cryptoRegistry, tenantScope } from '@ameen/kernel';
import type { ServerOptions } from '@ameen/server';
import { createNotes } from '../../docs/examples/channel/notes.js';
import { demoStaff } from '../lib/demo.mjs';
import { send, type Answer } from '../lib/http-client.mjs';
import { assertSame, scenario, webTalker, type Heard, type Talker } from './channel-scenario.js';
import { repoRoot } from './helpers.js';
import { key, worldOf, type World } from './server-helpers.js';

const SHOP = 'demo-shop';
const SECRET = 'a-made-up-secret-of-the-notes-01';
const FROM = '+00 000 000 417';
const ASKED = 'where is my order DS-20417';
const scope = tenantScope(SHOP);
const actor = { kind: 'staff', id: 'demo-privacy' } as const;

interface Notes {
  readonly world: World;
  /** As the provider sends it. */
  note(text: string, more?: { readonly id?: string; readonly from?: string; readonly at?: number; readonly secret?: string; readonly tenant?: string }): Promise<Answer>;
  says(text: string, from?: string): Promise<string>;
  digits(customer: string, claims?: Record<string, unknown>): Promise<string>;
  signIn(customer: string, from?: string): Promise<void>;
}

async function notesOf(t: TestContext, server: Partial<ServerOptions> = {}): Promise<Notes> {
  const world = await worldOf(t, { tenants: ['demo-shop', 'demo-hotel'], server: { environment: { 'demo-shop_NOTES': SECRET }, ...server, settings: { tenantSecretPrefixes: { env: '{tenant}_' }, ...(server.settings as object) } } });
  const notes = createNotes({ modules: world.server.modules, secrets: { [SHOP]: 'env:demo-shop_NOTES' } });
  const door = createServer((request, response) => void notes.handle(request, response));
  await new Promise<void>((resolve) => void door.listen(0, '127.0.0.1', resolve));
  t.after(() => void door.close());
  const address = { host: '127.0.0.1', port: (door.address() as AddressInfo).port };
  const note: Notes['note'] = (text, { id = key(), from = FROM, at = Date.now(), secret = SECRET, tenant = SHOP } = {}) => {
    const body = { id, from, text, at };
    const signed = cryptoRegistry.mac(cryptoRegistry.importSecretKey({ alg: 'hmac-sha-256', kid: 'notes', bytes: new TextEncoder().encode(secret) }), JSON.stringify(body)).value;
    return send(address, `${tenant}.localhost`, '/notes', { body, headers: { 'x-notes-signature': signed } });
  };
  const says: Notes['says'] = async (text, from = FROM) => {
    const answer = await note(text, { from });
    assert.equal(answer.status, 200, answer.text);
    return String(answer.json.text);
  };
  const digits: Notes['digits'] = async (customer, claims = {}) => String((await send(address, `${SHOP}.localhost`, '/notes/digits', { method: 'POST', token: world.signIn.token(SHOP, customer, claims) })).json.digits);
  return {
    world, note, says, digits,
    async signIn(customer, from) {
      assert.match(await says(ASKED, from), /8 digits/);
      assert.match(await says(await digits(customer), from), /You are signed in/);
    },
  };
}

const choicesIn = (text: string): string[] => [...text.matchAll(/^\d+ (\S.*)$/gm)].map((found) => found[1] ?? '');
const executed = async ({ world }: Notes, action: string): Promise<number> => (await world.outcomes(SHOP, action)).filter((one) => one === 'executed').length;

test('one script, the web and the notes of the guide: the same words, figures and choices, and the same receipts', async (t) => {
  const notes = await notesOf(t);
  await notes.signIn('cust-1');
  let shown: string[] = [];
  const hear = async (text: string): Promise<Heard> => {
    const said = await notes.says(text);
    shown = choicesIn(said);
    return { text: said, choices: shown };
  };
  const onNotes: Talker = { name: 'notes', say: hear, choose: (label) => hear(String(shown.indexOf(label) + 1)), outcomes: (id) => notes.world.outcomes(SHOP, id) };
  assertSame(await scenario(onNotes), await scenario(await webTalker(t)));
  // The ledger counts it as what it is, so the metering and the plans do.
  const turns = (await notes.world.ledger(SHOP)).filter(({ data }) => data['channel'] === 'notes');
  assert.ok(turns.length > 5);
});

test('a note that somebody else signed, that no tenant takes, or that is none, is refused, and the first is written down', async (t) => {
  const notes = await notesOf(t);
  assert.equal((await notes.note('hello', { secret: 'another-secret-of-somebody-else-1' })).status, 401);
  assert.equal((await notes.world.ledger(SHOP, 'notes.request.refused')).length, 1);
  assert.equal((await notes.note('hello', { tenant: 'demo-hotel' })).status, 404, 'the channel is off there');
  assert.equal((await notes.note('hello', { tenant: 'nobody' })).status, 404);
  assert.equal((await notes.note('x'.repeat(5000))).status, 400);
  assert.equal((await notes.note('x'.repeat(20_000))).status, 400);
  assert.deepEqual((await notes.world.ledger(SHOP)).filter(({ data }) => data['channel'] === 'notes'), []);
});

test('a note that comes again is the same turn: one change, and the same answer', async (t) => {
  const notes = await notesOf(t);
  await notes.signIn('cust-1');
  assert.deepEqual(choicesIn(await notes.says('cancel order DS-20417')), ['Confirm', 'Cancel']);
  const [id, at] = [key(), Date.now()];
  const first = await notes.note('1', { id, at });
  const again = await notes.note('1', { id, at });
  assert.equal(again.json.text, first.json.text);
  assert.equal(await executed(notes, 'orders.cancel_order'), 1);
});

test('a number or a yes that was written before the question was asked is no answer to it', async (t) => {
  const notes = await notesOf(t);
  await notes.signIn('cust-1');
  for (const early of ['1', 'yes']) {
    await notes.says('cancel order DS-20417');
    await notes.note(early, { at: Date.now() - 60_000 });
    assert.equal(await executed(notes, 'orders.cancel_order'), 0, early);
  }
});

test('whoever holds a telephone is nobody until the digits of the site say so; digits are used once, and tries end', async (t) => {
  const notes = await notesOf(t);
  const stranger = await notes.says(ASKED);
  assert.match(stranger, /^You are chatting with an automated assistant[\s\S]*8 digits/, 'first of all, what they write to');
  assert.equal(await executed(notes, 'orders.track_order'), 0);
  const digits = await notes.digits('cust-1');
  const id = key();
  for (const time of ['first', 'again']) assert.match(String((await notes.note(digits, { id })).json.text), /^You are signed in/, `${time}: the provider may not have got the answer`);
  assert.match(await notes.says(ASKED), /DS-20417/);
  assert.equal(await executed(notes, 'orders.track_order'), 1);
  // Another telephone with the same digits, and then with guesses.
  await notes.says(ASKED, '+00 2');
  assert.match(await notes.says(digits, '+00 2'), /not the digits/);
  for (let guess = 0; guess < 4; guess += 1) assert.match(await notes.says(`0000000${guess}`, '+00 2'), /not the digits/);
  assert.match(await notes.says(await notes.digits('cust-1'), '+00 2'), /too often/, 'right digits do not help any more');
  // And it ends when they say so.
  assert.match(await notes.says('sign out'), /signed out/);
  assert.match(await notes.says(ASKED), /8 digits/);
});

test('digits are never worth a fresh proof of who it is, whatever the site had', async (t) => {
  const notes = await notesOf(t);
  const fresh = { acr: 'step_up' };
  const { identity } = notes.world.server.modules;
  await identity.issuers.put(scope, { ...notes.world.signIn.issuer(SHOP), stepUpAcr: ['step_up'] }, demoStaff('platform:demo-operator', SHOP, ['platform:owner']));
  const who = await identity.authenticate(scope, { kind: 'bearer', token: new SecretValue(notes.world.signIn.token(SHOP, 'cust-1', fresh)) });
  assert.equal(who.authLevel, 'step_up', 'on the site it is one');
  await notes.says(ASKED);
  assert.match(await notes.says(await notes.digits('cust-1', fresh)), /You are signed in/);
  assert.deepEqual((await notes.world.ledger(SHOP, 'notes.signed_in')).map(({ data }) => data['level']), ['authenticated']);
});

test('a sign-in ends after an hour, also when that of the site goes on, and the next one who writes is nobody again', async (t) => {
  let later = 0;
  const notes = await notesOf(t, { clock: { now: () => Date.now() + later } });
  await notes.says(ASKED);
  assert.match(await notes.says(await notes.digits('cust-1', { exp: Math.floor(Date.now() / 1000) + 3 * 3600 })), /You are signed in/);
  const passes = async (minutes: number): Promise<void> => {
    later = minutes * 60_000;
    // What the server does by itself every few seconds.
    await notes.world.server.modules.mode.refresh();
  };
  await passes(55);
  assert.match(await notes.says(ASKED), /DS-20417/);
  assert.equal(await executed(notes, 'orders.track_order'), 1);
  await passes(61);
  assert.match(await notes.says(ASKED), /8 digits/);
  assert.equal(await executed(notes, 'orders.track_order'), 1);
});

test('a consent is given to the text that was shown: when another took its place, that one is asked for', async (t) => {
  const notes = await notesOf(t, { settings: { requiredConsent: ['service'] } });
  const { consent } = notes.world.server.modules.trust;
  const inForce = async (version: string, en: string): Promise<void> => {
    await consent.draftVersion(scope, { purpose: 'service', version, texts: { en }, actor });
    await consent.activateVersion(scope, { purpose: 'service', version, actor });
  };
  await inForce('1', 'We use what you write to answer you.');
  await notes.says('what are your opening hours');
  await inForce('2', 'We use what you write to answer you, and keep it for a year.');
  assert.match(await notes.says('I agree'), /keep it for a year[\s\S]*write: I agree/);
  assert.match(await notes.says('I agree'), /Thank you/);
});

test('what the channel says by itself is said again, word for word, when the same note comes again', async (t) => {
  const notes = await notesOf(t);
  await notes.signIn('cust-1');
  const id = key();
  const [first, again] = [await notes.note('sign out', { id }), await notes.note('sign out', { id })];
  assert.match(String(first.json.text), /signed out/);
  assert.equal(again.json.text, first.json.text);
  assert.equal((await notes.world.ledger(SHOP)).filter(({ data }) => data['channel'] === 'notes').length, 1, 'and no turn was made of it');
});

test('without the consent that the operator demands nothing is done with what somebody writes, and the notice comes first', async (t) => {
  const notes = await notesOf(t, { settings: { requiredConsent: ['service'] } });
  const { consent } = notes.world.server.modules.trust;
  await consent.draftVersion(scope, { purpose: 'service', version: '1', texts: { en: 'We use what you write to answer you.' }, actor });
  await consent.activateVersion(scope, { purpose: 'service', version: '1', actor });
  const asked = await notes.says('what are your opening hours');
  assert.match(asked, /^You are chatting with an automated assistant[\s\S]*We use what you write to answer you/);
  assert.match(await notes.says('ok'), /To go on, write: I agree/);
  assert.deepEqual((await notes.world.ledger(SHOP)).filter(({ data }) => data['channel'] === 'notes' && data['requestId'] !== undefined), []);
  assert.match(await notes.says('I agree'), /Thank you/);
  assert.doesNotMatch(await notes.says('what are your opening hours'), /I agree/);
});

test('a request about personal data finds the line, an erasure ends the sign-in, and the number is in no record', async (t) => {
  const notes = await notesOf(t);
  const { requests } = notes.world.server.modules.trust;
  const fulfil = async (type: 'access' | 'erasure'): Promise<string> => JSON.stringify(await requests.fulfil(scope, (await requests.open(scope, { subjectId: 'cust-1', type, channel: 'web', actor })).id, { actor }));
  await notes.signIn('cust-1');
  await notes.says(ASKED);
  const copy = await fulfil('access');
  assert.match(copy, /line:notes:[a-h]{44}/);
  assert.match(copy, /signedInUntil/);
  assert.doesNotMatch(copy, /000 417/);
  await fulfil('erasure');
  assert.match(await notes.says(ASKED), /8 digits/);
  assert.doesNotMatch(JSON.stringify(await notes.world.ledger(SHOP)), /000 417/);
});

test('one line cannot write without end, and another is not held up by it', async (t) => {
  const notes = await notesOf(t);
  const answers = [];
  for (let count = 0; count < 45; count += 1) answers.push((await notes.note('what are your opening hours')).status);
  assert.ok(answers.includes(429));
  assert.equal((await notes.note('what are your opening hours', { from: '+00 3' })).status, 200);
});

test('the program of the guide that starts the platform with the channel starts', async (t) => {
  const child = spawn(process.execPath, ['docs/examples/channel/start.ts'], { cwd: repoRoot, env: { ...process.env, PORT: '0', NOTES_PORT: '0', HOST: '127.0.0.1' }, stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(() => child.kill());
  let said = '';
  await new Promise<void>((resolve, reject) => {
    for (const from of [child.stdout, child.stderr]) from.on('data', (part: Buffer) => {
      said += String(part);
      if (said.includes('server.started')) setTimeout(resolve, 500);
    });
    child.once('exit', () => reject(new Error(said.slice(-2000))));
  });
  assert.equal(child.exitCode, null);
});
