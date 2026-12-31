/** A number is no sign-in. How a customer signs in for a conversation, and what a link is worth to somebody else. Decision 0124. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { HOUR, SHOP, lines, said } from './whatsapp-kit.js';

const LINK = /^http:\/\/demo-shop\.localhost\/v1\/whatsapp\/sign-in\?code=[A-Za-z0-9_-]{43}$/;
const ASKS = 'where is my order DS-20417';

test('without a sign-in nothing of a customer is told or done; after the link and its digits it is, for one hour, and until they sign out', async (t) => {
  const { simulator, write, enter, later, ledger, digitsOf, lineOf } = await lines(t);
  const phone = simulator.phone('971500000001');
  const refused = await write(phone, ASKS);
  assert.doesNotMatch(said(refused), /out for delivery/);
  assert.match(String(refused.at(-1)?.url), LINK, 'a code and nothing else: no session, no number, no name');
  const digits = await digitsOf(String(refused.at(-1)?.url), 'cust-1');
  assert.match(digits, /^\d{8}$/);
  assert.doesNotMatch(said(await write(phone, ASKS)), /out for delivery/, 'not before the digits are typed');
  assert.match(said(await write(phone, digits.replace(/(\d{4})/, '$1 '))), /You are signed in here for one hour at most/);
  assert.match(said(await write(phone, ASKS)), /out for delivery/);
  assert.match(said(await write(phone, 'Sign out')), /You are signed out here/);
  assert.doesNotMatch(said(await write(phone, ASKS)), /out for delivery/);
  await enter(phone, 'cust-1');
  await later(HOUR);
  const after = await write(phone, ASKS);
  assert.doesNotMatch(said(after), /out for delivery/);
  assert.match(String(after.at(-1)?.url), LINK);
  const records = await ledger(SHOP);
  assert.deepEqual(records.filter(({ type }) => type.startsWith('whatsapp.sign_in')).map(({ type }) => type.slice(17)), ['begun', 'ended', 'begun']);
  assert.ok(!JSON.stringify(records).includes(digits));
  assert.match(await lineOf('971500000001'), /^line:whatsapp:/);
});

test('opening the page does nothing; a link is used once, by the browser that began, from our own page, and only the last one counts', async (t) => {
  const { simulator, customers, write, page, digitsOf, later } = await lines(t);
  const phone = simulator.phone('971500000001');
  const linkOf = async (): Promise<URL> => new URL(String((await write(phone, ASKS)).at(-1)?.url));
  const first = await linkOf();
  const shown = await page(`${first.pathname}${first.search}`);
  assert.equal(shown.status, 200);
  assert.match(shown.text, /ends in <bdi>01<\/bdi>/);
  assert.doesNotMatch(shown.text, /97150|cust|<script/);
  assert.match(String(shown.headers['content-security-policy']), /default-src 'none'.*form-action 'self' https:\/\/93\.184\.215\.15/);
  assert.deepEqual([shown.headers['cache-control'], shown.headers['referrer-policy']], ['no-store', 'no-referrer']);
  const second = await linkOf();
  assert.equal((await page(`${first.pathname}${first.search}`)).status, 404, 'an earlier link is of no use');
  const body = new URLSearchParams({ code: String(second.searchParams.get('code')), issuer: 'https://sign-in.demo-shop.example' }).toString();
  assert.equal((await page(second.pathname, { body, headers: { origin: 'https://evil.example' } })).status, 403);
  assert.equal((await page(second.pathname, { body, headers: { 'sec-fetch-site': 'cross-site' } })).status, 403);
  // Begun here and ended in a browser that did not begin it.
  const begun = await page(second.pathname, { body });
  const { searchParams } = new URL(String(begun.headers.location));
  assert.equal(searchParams.get('code_challenge_method'), 'S256');
  assert.ok(!begun.headers.location?.includes(String(second.searchParams.get('code'))), 'the identity provider is not told the code');
  const state = String(searchParams.get('state'));
  for (const headers of [{}, { cookie: 'ameen_line=another-code-of-thirty-letters-x' }] as Record<string, string>[]) assert.equal((await page(`/v1/whatsapp/callback?code=x&state=${state}`, { headers })).status, 404);
  // A sign-in of somebody else, brought to the browser that began this one.
  const theirs = new URL(String(customers.chosen(new URLSearchParams([...searchParams, ['who', 'cust-2']])).location));
  const cookie = String(begun.headers['set-cookie']?.[0]).split(';', 1)[0] as string;
  assert.equal((await page(`/v1/whatsapp/callback?code=${theirs.searchParams.get('code')}&state=of-somebody-else`, { headers: { cookie } })).status, 404);
  const digits = await digitsOf(second.href, 'cust-1');
  assert.equal((await page(`${second.pathname}${second.search}`)).status, 404, 'used up');
  assert.match(said(await write(phone, digits)), /You are signed in/);
  await write(phone, 'sign out');
  const third = await linkOf();
  await later(11 * 60_000);
  assert.equal((await page(`${third.pathname}${third.search}`)).status, 404, 'ten minutes and no longer');
});

test('whoever sends their own link to a customer is not signed in by it: the digits are of use only where the link came from, and five wrong ones end it', async (t) => {
  const { simulator, write, digitsOf, ledger } = await lines(t);
  const [thief, victim] = [simulator.phone('971500000666'), simulator.phone('971500000001')];
  const link = String((await write(thief, ASKS)).at(-1)?.url);
  const digits = await digitsOf(link, 'cust-1');
  await write(victim, 'hello');
  assert.doesNotMatch(said(await write(victim, digits)), /signed in/, 'in another conversation they are only digits');
  assert.doesNotMatch(said(await write(thief, ASKS)), /out for delivery/);
  const wrong = digits === '00000000' ? '11111111' : '00000000';
  // Whoever goes through another link gets other digits, and those of the one before are void.
  const again = await digitsOf(String(thief.last?.url), 'cust-1');
  assert.match(said(await write(thief, digits)), again === digits ? /signed in/ : /not the digits/);
  for (let n = 0; n < 3; n += 1) assert.match(said(await write(thief, wrong)), /not the digits/);
  assert.match(said(await write(thief, wrong)), /wrong too often/);
  assert.doesNotMatch(said(await write(thief, again)), /signed in/);
  assert.deepEqual((await ledger(SHOP, 'whatsapp.sign_in.refused')).map(({ data }) => data['reason']), ['digits']);
});

test('a number that went to somebody else takes no sign-in with it, and a tenant without a sign-in for its customers sends no link', async (t) => {
  const { simulator, write, enter, quiet, server, customers } = await lines(t);
  const phone = simulator.phone('971500000001');
  await enter(phone, 'cust-1');
  await phone.send({ type: 'system', system: { type: 'user_changed_number', wa_id: '971500000009' } });
  await quiet();
  assert.doesNotMatch(said(await write(phone, ASKS)), /out for delivery/);
  const { signIn: _none, ...issuer } = customers.issuer(SHOP) as Record<string, unknown>;
  const { demoStaff } = await import('../lib/demo.mjs');
  const { tenantScope } = await import('@ameen/kernel');
  await server.modules.identity.issuers.put(tenantScope(SHOP), issuer as never, demoStaff('platform:demo-operator', SHOP, ['platform:owner']));
  const last = await write(phone, ASKS);
  assert.ok(last.every(({ url }) => url === undefined));
  assert.match(said(last), /Sign in is required/);
});

test('a sign-in counts only from the identity provider it was begun at, and only the token that was made for it: with another issuer in the address, or the number of another sign-in in the token, no digits are shown', async (t) => {
  let own: Record<string, unknown> = {};
  const { simulator, write, through, customers } = await lines(t, { inToken: () => own });
  const phone = simulator.phone('971500000001');
  const { issuer } = customers.issuer(SHOP) as unknown as { readonly issuer: string };
  const last = async (more?: Record<string, string>): Promise<readonly [number, boolean]> => {
    const { status, text } = await through(String((await write(phone, ASKS)).at(-1)?.url), 'cust-1', more);
    return [status, text.includes('class="digits"')];
  };
  assert.deepEqual(await last({ iss: 'https://second.demo-shop.example' }), [404, false], 'the address names another issuer');
  own = { nonce: 'of-another-sign-in' };
  assert.deepEqual(await last(), [404, false], 'the token was made for another sign-in');
  own = {};
  assert.deepEqual(await last({ iss: issuer }), [200, true]);
});
