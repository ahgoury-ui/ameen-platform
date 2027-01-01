/** What the operator writes about trials, and the two ways a letter takes. */
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { Outbound } from '@ameen/action-gateway';
import { SecretValue, cryptoRegistry, platformScope, type SecretRef } from '@ameen/kernel';
import { parseOperatorSettings } from '../src/settings.js';
import { trialAt, trialCookie } from '../src/trials/door.js';
import { createMailDirectory, createMailPost } from '../src/trials/mail.js';
import { closedToTrials } from '../src/trials/outbound.js';

const SIGN_UP = { host: 'try.demo.example', trials: 'trials.demo.example', packs: ['generic'], mail: { url: 'https://mail.demo.example/send', credentialRef: 'env://MAIL_KEY', from: 'trials@demo.example' } };
const parse = (signUp: object, more: object = {}) => parseOperatorSettings(JSON.stringify({ signUp, ...more }), ['env']).signUp;
const LETTER = { id: 'letter-1', to: 'one@visitors.example', subject: 'Your link', text: 'Hello' };

test('the settings of sign-up: what is not said has a bound of its own, and what could not hold is refused', () => {
  assert.deepEqual(parse(SIGN_UP), { ...SIGN_UP, listening: {}, days: 14, warnDays: 2, atOnce: 50, perDay: 20, mailsPerDay: 200, perNetwork: 5, perAddress: 3 });
  assert.equal(parse({ ...SIGN_UP, days: 1 })?.warnDays, 0);
  assert.equal(parse({ ...SIGN_UP, port: 'own' })?.port, 'own');
  assert.equal(parseOperatorSettings('{}', ['env']).signUp, undefined);
  const wrong: object[] = [
    { host: 'Try.demo.example' }, { host: 'localhost' }, { host: 'try.demo.example:80' }, { host: 'one.trials.demo.example' }, { trials: 'try.demo.example' }, { trials: 'demo.example' }, { packs: [] }, { packs: ['generic', 'generic'] },
    { days: 0 }, { days: 91 }, { days: 3, warnDays: 3 }, { atOnce: 0 }, { atOnce: 501 }, { perNetwork: 1.5 }, { port: 0 }, { models: { routes: ['main'] } }, { models: { routes: [], dailyTokens: 5 } }, { another: 1 },
    { mail: {} }, { mail: { directory: 'x', from: 'a@b.example' } }, { mail: { ...SIGN_UP.mail, url: 'http://mail.demo.example' } }, { mail: { ...SIGN_UP.mail, credentialRef: 'the key itself' } }, { mail: { ...SIGN_UP.mail, from: 'a@b\nBcc: x' } },
  ];
  for (const change of wrong) assert.throws(() => parse({ ...SIGN_UP, ...change }), { code: 'validation_failed' }, JSON.stringify(change));
  assert.throws(() => parse(SIGN_UP, { consoleHost: 'try.demo.example' }), /another host than consoleHost/);
  assert.throws(() => parse(SIGN_UP, { consoleHost: 'console.trials.demo.example' }), /for trials and nothing else/);
});

test('a letter in the directory is there as a whole, and gone an hour later; what is not a letter stays', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'ameen-mail-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const mail = createMailDirectory(join(directory, 'letters'), cryptoRegistry);
  await mail.send(platformScope(), LETTER);
  const at = join(directory, 'letters');
  const [name = ''] = await readdir(at);
  assert.equal(await readFile(join(at, name), 'utf8'), 'To: one@visitors.example\nSubject: Your link\n\nHello');
  await writeFile(join(at, 'notes.txt'), 'mine');
  const old = new Date(Date.now() - 61 * 60_000);
  for (const one of [name, 'notes.txt']) await utimes(join(at, one), old, old);
  await mail.send(platformScope(), { ...LETTER, id: 'letter-2' });
  const left = await readdir(at);
  assert.deepEqual([left.length, left.includes(name), left.includes('notes.txt')], [2, false, true]);
});

test('a letter over https goes as the operator, with the key in a header, and a refusal says nothing of whom it was for', async () => {
  const sent: { readonly tenant: string; readonly url: string; readonly request: { readonly headers: Record<string, string>; readonly body: string } }[] = [];
  let status = 202;
  const outbound = {
    check: async (tenant: string, url: string) => ({ tenant, url }),
    send: async ({ tenant, url }: { tenant: string; url: string }, request: never) => (sent.push({ tenant, url, request }), { status, headers: {}, body: new TextEncoder().encode('no such person: one@visitors.example') }),
  } as unknown as Outbound;
  const post = createMailPost({ ...SIGN_UP.mail, credentialRef: SIGN_UP.mail.credentialRef as SecretRef }, { outbound, secrets: { resolve: async () => new SecretValue('made-up-key\n') } });
  await post.send(platformScope(), LETTER);
  assert.deepEqual([sent[0]?.tenant, sent[0]?.url, sent[0]?.request.headers['authorization'], sent[0]?.request.headers['idempotency-key']], ['ameen-platform', SIGN_UP.mail.url, 'Bearer made-up-key', 'letter-1']);
  assert.deepEqual(JSON.parse(sent[0]?.request.body ?? ''), { from: 'trials@demo.example', to: LETTER.to, subject: LETTER.subject, text: LETTER.text });
  for (status of [302, 400, 500]) await assert.rejects(post.send(platformScope(), LETTER), (error: Error) => !/visitors/.test(`${error.message}${JSON.stringify(error)}`) && new RegExp(String(status)).test(error.message));
});

test('the guard for outgoing requests has no way out for a trial, by either of its doors', async () => {
  const asked: string[] = [];
  const open = { check: async (tenant: string) => asked.push(tenant), checkHost: async (tenant: string) => asked.push(tenant), send: async () => undefined } as unknown as Outbound;
  const closed = closedToTrials(open);
  await assert.rejects(closed.check('trial-aaaaaaaaaaaaaaaa', 'https://www.demo-shop.example'), { code: 'forbidden' });
  await assert.rejects(closed.checkHost('trial-aaaaaaaaaaaaaaaa', 'postgres', 'db.demo-shop.example', 5432, false), { code: 'forbidden' });
  await closed.check('demo-shop', 'https://www.demo-shop.example');
  await closed.checkHost('demo-shop', 'postgres', 'db.demo-shop.example', 5432, false);
  assert.deepEqual(asked, ['demo-shop', 'demo-shop']);
});

test('the host of a trial is worked out from its name alone, and its cookie is for that host alone', () => {
  const id = 'trial-abcdefghijklmnop';
  assert.equal(trialAt(`${id}.trials.demo.example:443`, 'trials.demo.example'), id);
  assert.equal(trialAt(`${id.toUpperCase()}.Trials.demo.example`, 'trials.demo.example'), id);
  for (const host of [`${id}.demo.example`, `x.${id}.trials.demo.example`, `demo-shop.trials.demo.example`, 'trials.demo.example', `${id}.trials.demo.example.evil.example`, `${id}.xtrials.demo.example`]) assert.equal(trialAt(host, 'trials.demo.example'), undefined, host);
  assert.equal(trialAt(`${id}.trials.demo.example`, undefined), undefined);
  assert.equal(trialCookie(`${id}.trials.demo.example`, true, 'word'), '__Host-ameen_trial=word; Path=/; HttpOnly; SameSite=Strict; Max-Age=43200; Secure');
});
