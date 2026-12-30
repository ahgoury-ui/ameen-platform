/** How staff sign in to the console in a browser: the code flow with PKCE, a cookie no script reads, and what a page of somebody else's cannot do with it. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cryptoRegistry, tenantScope } from '@ameen/kernel';
import type { TransportReply, TransportRequest } from '@ameen/action-gateway';
import { createDemoStaff, CONSOLE_HOST } from '../lib/demo-staff.mjs';
import { send, type Answer } from '../lib/http-client.mjs';
import { PLATFORM, adminWorld, hostOf, watched, type AdminWorld } from './admin-helpers.js';

const SHOP = 'demo-shop';
const SITE = 'http://localhost:1';
const cookieOf = (answer: Answer, name: string): string => {
  const line = (answer.headers['set-cookie'] ?? []).find((one) => one.startsWith(`${name}=`));
  return line === undefined ? '' : (line.split(';')[0] as string);
};
const FLOW = 'ameen_console_flow';
const SESSION = 'ameen_console_session';

test('the way in: to the issuer with a challenge, back with a code, and a cookie that is worth what the token in it is', async (t) => {
  const asked: TransportRequest[] = [];
  let answer: (form: URLSearchParams) => unknown = () => ({});
  let world: AdminWorld | undefined;
  world = await adminWorld(t, { site: SITE, settings: { outbound: [{ origin: SITE }] }, server: { transport: async (request): Promise<TransportReply> => {
    asked.push(request);
    return { status: 200, headers: {}, body: new TextEncoder().encode(JSON.stringify(answer(new URLSearchParams(request.body)))) };
  } } });
  const { staff, server } = world;
  const get = (path: string, headers: Record<string, string> = {}): Promise<Answer> => send(server.address, hostOf(SHOP), path, { headers });
  const offered = (await get('/admin/session')).json;
  assert.deepEqual([offered.level, offered.tenantId], ['tenant', SHOP]);
  assert.equal(offered.signIn.length, 2, 'the tenant\'s own staff and the operator\'s');

  const begin = async (): Promise<{ url: URL; flow: string }> => {
    const started = await get(`/admin/session/start?issuer=${encodeURIComponent(staff.issuer(SHOP).issuer)}`);
    assert.equal(started.status, 302);
    const line = String(started.headers['set-cookie']);
    assert.match(line, /HttpOnly; SameSite=Lax; Max-Age=600/);
    return { url: new URL(String(started.headers.location)), flow: cookieOf(started, FLOW) };
  };
  const { url, flow } = await begin();
  const query = Object.fromEntries(url.searchParams);
  assert.deepEqual([url.origin + url.pathname, query['response_type'], query['code_challenge_method'], query['redirect_uri']], [`${SITE}/staff`, 'code', 'S256', `http://${hostOf(SHOP)}/admin/session/callback`]);
  answer = (form) => {
    assert.equal(cryptoRegistry.hash('sha-256', String(form.get('code_verifier'))).value, query['code_challenge']);
    assert.deepEqual([form.get('grant_type'), form.get('code'), form.get('redirect_uri')], ['authorization_code', 'the-code', query['redirect_uri']]);
    return { id_token: staff.token(SHOP, 'demo-admin', { nonce: query['nonce'] }) };
  };
  const back = await get(`/admin/session/callback?code=the-code&state=${query['state']}`, { cookie: flow });
  assert.deepEqual([back.status, back.headers.location], [303, '/admin'], 'neither the code nor the token stay in an address');
  const lines = back.headers['set-cookie'] ?? [];
  assert.ok(lines.some((line) => line.startsWith(`${SESSION}=`) && /; Path=\/; HttpOnly; SameSite=Strict; Max-Age=3[56]\d\d$/.test(line)), lines.join('\n'));
  const session = cookieOf(back, SESSION);
  const own = { cookie: session, 'x-ameen-console': '1' };
  const origin = `http://${hostOf(SHOP)}`;
  assert.equal((await get('/admin/api/me', own)).json.id, 'demo-admin');

  // Pages of somebody else's, with the cookie the browser might add.
  const write = (headers: Record<string, string>): Promise<Answer> => send(server.address, hostOf(SHOP), '/admin/api/switches', { method: 'PUT', body: { mode: 'stopped', reason: 'from elsewhere' }, headers: { cookie: session, ...headers } });
  for (const headers of [{}, { origin }, { 'x-ameen-console': '1' }, { 'x-ameen-console': '1', origin: 'https://evil.example' }, { 'x-ameen-console': '1', origin: 'null' }, { 'x-ameen-console': '1', origin: origin.replace('http:', 'https:') }, { 'x-ameen-console': '1', origin, 'sec-fetch-site': 'same-site' }] as Record<string, string>[]) assert.equal((await write(headers)).status, 403, JSON.stringify(headers));
  assert.equal((await get('/admin/api/me', { cookie: session })).status, 403);
  const preflight = await send(server.address, hostOf(SHOP), '/admin/api/switches', { method: 'OPTIONS', headers: { origin: 'https://www.demo-shop.example' } });
  assert.equal(preflight.headers['access-control-allow-origin'], undefined, 'also not to the sites that may embed the chat');
  assert.equal((await write({ 'x-ameen-console': '1', origin })).status, 200);
  assert.equal((await send(server.address, hostOf(SHOP), '/v1/disclosure', { body: {}, headers: { cookie: session } })).json.signedIn, false, 'the cookie signs nobody in to the chat');

  // The cookie of one tenant is worth nothing at another host, nor at the platform's.
  assert.equal((await send(server.address, CONSOLE_HOST, '/admin/api/platform/me', { headers: own })).status, 401);

  // Signing out ends the token itself, also for somebody who kept a copy.
  assert.equal((await send(server.address, hostOf(SHOP), '/admin/session/end', { method: 'POST', headers: { cookie: session } })).status, 403);
  const out = await send(server.address, hostOf(SHOP), '/admin/session/end', { method: 'POST', headers: { ...own, origin } });
  assert.equal(out.status, 204);
  assert.match(String(out.headers['set-cookie']), new RegExp(`${SESSION}=; .*Max-Age=0`));
  assert.equal((await get('/admin/api/me', own)).status, 401);
  assert.equal((await send(server.address, hostOf(SHOP), '/admin/api/me', { token: session.slice(SESSION.length + 1) })).status, 401);

  // Both are on the tenant's own record, once each.
  const { records } = await server.modules.trust.ledger.read(tenantScope(SHOP), { limit: 1000 });
  assert.deepEqual(records.filter(({ body }) => String(body['type']).startsWith('server.staff.')).map(({ body }) => [body['type'], body['actor']]), ['signed_in', 'signed_out'].map((what) => [`server.staff.${what}`, { kind: 'staff', id: 'demo-admin' }]));
});

test('a ledger that takes nothing keeps no staff out: the sign-in goes on, is said in the log and counted', async (t) => {
  let token = '';
  let broken = false;
  const world = await adminWorld(t, {
    site: SITE, settings: { outbound: [{ origin: SITE }] },
    server: { transport: async () => ({ status: 200, headers: {}, body: new TextEncoder().encode(JSON.stringify({ id_token: token })) }), wrapStore: watched((call, args) => { if (broken && call.startsWith('events.append') && JSON.stringify(args).includes('server.staff.signed_in')) throw new Error('no room'); }) },
  });
  const { staff, server } = world;
  const get = (path: string, headers: Record<string, string> = {}): Promise<Answer> => send(server.address, hostOf(SHOP), path, { headers });
  const start = await get(`/admin/session/start?issuer=${encodeURIComponent(staff.issuer(SHOP).issuer)}`);
  const { state = '', nonce = '' } = Object.fromEntries(new URL(String(start.headers.location)).searchParams);
  token = staff.token(SHOP, 'demo-admin', { nonce });
  broken = true;
  const back = await get(`/admin/session/callback?code=c&state=${state}`, { cookie: cookieOf(start, FLOW) });
  assert.deepEqual([back.headers.location, server.counters().signInsUnrecorded], ['/admin', 1]);
  assert.ok(world.log.some(({ event, fields }) => event === 'console.sign_in.unrecorded' && fields['tenant'] === SHOP));
});

test('a sign-in that is not this browser\'s own, or whose token is not for it, ends nowhere', async (t) => {
  let token = '';
  const world = await adminWorld(t, { site: SITE, settings: { outbound: [{ origin: SITE }] }, server: { transport: async () => ({ status: 200, headers: {}, body: new TextEncoder().encode(JSON.stringify({ id_token: token })) }) } });
  const { staff, server } = world;
  const get = (path: string, headers: Record<string, string> = {}): Promise<Answer> => send(server.address, hostOf(SHOP), path, { headers });
  const start = await get(`/admin/session/start?issuer=${encodeURIComponent(staff.issuer(SHOP).issuer)}`);
  const flow = cookieOf(start, FLOW);
  const { state = '', nonce = '' } = Object.fromEntries(new URL(String(start.headers.location)).searchParams);
  const good = (): string => staff.token(SHOP, 'demo-admin', { nonce });
  const stranger = createDemoStaff(SITE);
  const cases: Record<string, readonly [token: string, path: string, cookie: string]> = {
    'no cookie of this browser': [good(), `code=c&state=${state}`, ''],
    'another state': [good(), 'code=c&state=other', flow],
    'no code': [good(), `state=${state}&error=access_denied`, flow],
    'another issuer answered': [good(), `code=c&state=${state}&iss=https://evil.example`, flow],
    'a token of another sign-in': [staff.token(SHOP, 'demo-admin', { nonce: 'other' }), `code=c&state=${state}`, flow],
    'a token for another tenant': [staff.token('demo-bank', 'demo-admin', { nonce }), `code=c&state=${state}`, flow],
    'a token signed by nobody known': [stranger.token(SHOP, 'demo-admin', { nonce }), `code=c&state=${state}`, flow],
    'a token that has run out': [staff.token(SHOP, 'demo-admin', { nonce, exp: 1000 }), `code=c&state=${state}`, flow],
    'a token too large for a cookie': [staff.token(SHOP, 'demo-admin', { nonce, more: 'x'.repeat(4000) }), `code=c&state=${state}`, flow],
    'no token': ['', `code=c&state=${state}`, flow],
  };
  for (const [what, [given, path, cookie]] of Object.entries(cases)) {
    token = given;
    const answer = await get(`/admin/session/callback?${path}`, cookie === '' ? {} : { cookie });
    // An answer to a sign-in this browser does not have open is told as that, so that the page can say what to do; every other reason stays in the log.
    const stale = what === 'no cookie of this browser' || what === 'another state';
    assert.deepEqual([answer.status, answer.headers.location], [303, `/admin?sign-in=${stale ? 'stale' : 'failed'}`], what);
    assert.equal(cookieOf(answer, SESSION), `${SESSION}=`, what);
  }
  assert.equal((await get('/admin/session/start?issuer=https://evil.example')).status, 404, 'only to an issuer this tenant has');
  const recorded = (await world.ledger(SHOP)).filter(({ type }) => type.startsWith('server.staff.'));
  assert.ok(recorded.length > 0 && recorded.every(({ type, data }) => type === 'server.staff.sign_in_failed' && /^[a-z0-9_]+$/.test(String(data['reason']))), JSON.stringify(recorded));
  assert.doesNotMatch(JSON.stringify(world.log), new RegExp(good().split('.')[2] as string));
});

test('going back and signing in as another person: the answer to a sign-in that is no longer open signs nobody in, ends the one that was, and the page is told which of the two it was', async (t) => {
  let token = '';
  const world = await adminWorld(t, { site: SITE, settings: { outbound: [{ origin: SITE }] }, server: { transport: async () => ({ status: 200, headers: {}, body: new TextEncoder().encode(JSON.stringify({ id_token: token })) }) } });
  const { staff, server } = world;
  const get = (path: string, headers: Record<string, string> = {}): Promise<Answer> => send(server.address, hostOf(SHOP), path, { headers });
  const start = await get(`/admin/session/start?issuer=${encodeURIComponent(staff.issuer(SHOP).issuer)}`);
  const { state = '', nonce = '' } = Object.fromEntries(new URL(String(start.headers.location)).searchParams);
  token = staff.token(SHOP, 'demo-admin', { nonce });
  const first = await get(`/admin/session/callback?code=c&state=${state}`, { cookie: cookieOf(start, FLOW) });
  assert.equal(first.headers.location, '/admin');
  const session = cookieOf(first, SESSION);
  assert.equal((await get('/admin/api/me', { cookie: session, 'x-ameen-console': '1' })).status, 200);
  // Back to the page of the issuer, and in as somebody else: its answer names the sign-in that has ended here.
  token = staff.token(SHOP, 'demo-operations', { nonce });
  const second = await get(`/admin/session/callback?code=d&state=${state}`, { cookie: session });
  assert.deepEqual([second.status, second.headers.location], [303, '/admin?sign-in=stale']);
  assert.equal(cookieOf(second, SESSION), `${SESSION}=`, 'the page says that nobody is signed in now, and that is so');
  const failed = (await world.ledger(SHOP)).filter(({ type }) => type === 'server.staff.sign_in_failed');
  assert.deepEqual(failed.map(({ data }) => data['reason']), ['state_mismatch']);
});

/** One token of 2030 with both spellings of its signature, (r, s) and (r, n - s): either verifies. Made once with a key that was thrown away, because the registry only verifies this algorithm. */
const ES256 = {
  key: { kty: 'EC', crv: 'P-256', kid: 'k1', x: 'f6DbQVcynPWlhcTJWrNh8lvbXhoym2arq6YNmSOJ99A', y: 'nRtGN9o8z5EidhlfFaUAFQ25F8KjBzyrnQye27k0N3k' },
  signed: 'eyJhbGciOiJFUzI1NiIsInR5cCI6IkpXVCIsImtpZCI6ImsxIn0.eyJpc3MiOiJodHRwczovL3N0YWZmLmVzMjU2LmV4YW1wbGUiLCJhdWQiOiJjb25zb2xlIiwic3ViIjoib25lIiwicm9sZXMiOlsicGxhdGZvcm06b3duZXIiXSwidGVuYW50IjoiYW1lZW4tcGxhdGZvcm0iLCJpYXQiOjE5MDAwMDAwMDAsImV4cCI6MTkwMDAwMzYwMH0',
  signatures: ['BZaBYfVOxtZ9VenSN4UDUP8WgxTU-4Z9kUm7BH1M3HVhMEb8rAywIUzZPVjzuQaCxy1fDMnMC6WnVwzcJ-bBlg', 'BZaBYfVOxtZ9VenSN4UDUP8WgxTU-4Z9kUm7BH1M3HWez7kCU_NP37MmwqcMRvl89bmboN1Lkt9MYr3m1Hxjuw'],
  issuedAt: 1_900_000_000,
};

test('the chat API takes no token of staff at all, so one that was signed out opens nothing there', async (t) => {
  const world = await adminWorld(t);
  const { server, staff } = world;
  const token = staff.token(SHOP, 'demo-admin');
  const asked = async (): Promise<readonly number[]> => {
    const answers = [];
    for (const [method, path] of [['POST', '/v1/disclosure'], ['POST', '/v1/chat'], ['POST', '/v1/sessions'], ['GET', '/v1/sessions/none']] as const) answers.push(await send(server.address, hostOf(SHOP), path, { method, token, ...(method === 'GET' ? {} : { body: {} }) }));
    for (const answer of answers) assert.doesNotMatch(answer.text, /demo-admin/);
    return answers.map(({ status }) => status);
  };
  const before = await asked();
  assert.deepEqual(before.filter((status) => status < 400), [], before.join());
  assert.equal(before[0], 403);
  assert.equal((await send(server.address, hostOf(SHOP), '/admin/session/end', { method: 'POST', headers: { cookie: `${SESSION}=${token}`, 'x-ameen-console': '1', origin: `http://${hostOf(SHOP)}` } })).status, 204);
  assert.equal((await send(server.address, hostOf(SHOP), '/admin/api/me', { token })).status, 401);
  assert.deepEqual(await asked(), before);
});

test('signing out ends a sign-in however its token is written, remembers nothing of what signs nobody in, and forgets with the token\'s own end', async (t) => {
  let now = (ES256.issuedAt + 10) * 1000;
  const issuer = { issuer: 'https://staff.es256.example', audiences: ['console'], algorithms: ['ES256'], jwks: { keys: [ES256.key] }, subjectKind: 'staff', roleClaim: 'roles', roleMap: { 'platform:owner': 'platform:owner' }, tenantClaim: 'tenant' };
  const world = await adminWorld(t, { settings: { platformIssuers: [issuer] }, server: { clock: { now: () => now } } });
  const { storage } = world.server.modules.store;
  const remembered = async (where: string): Promise<number> => (await storage.kv.list(tenantScope(where), 'server.sessions.ended')).items.length;
  const [token, other] = ES256.signatures.map((signature) => `${ES256.signed}.${signature}`) as [string, string];
  const me = async (bearer: string): Promise<number> => (await send(world.server.address, CONSOLE_HOST, '/admin/api/platform/me', { token: bearer })).status;
  const end = async (host: string, cookie: string): Promise<Answer> => send(world.server.address, host, '/admin/session/end', { method: 'POST', headers: { cookie: `${SESSION}=${cookie}`, 'x-ameen-console': '1', origin: `http://${host}` } });
  assert.deepEqual([await me(token), await me(other)], [200, 200]);
  for (const junk of ['anything', 'a.b.c', `${ES256.signed}.AAAA`, token.replace('.', '.e')]) {
    const answer = await end(CONSOLE_HOST, junk);
    assert.deepEqual([answer.status, cookieOf(answer, SESSION)], [204, `${SESSION}=`], 'the browser forgets it all the same');
  }
  assert.equal((await end(hostOf(SHOP), token)).status, 204);
  assert.deepEqual([await remembered(PLATFORM), await remembered(SHOP)], [0, 0]);
  assert.equal(await me(token), 200, 'none of that ended it');
  assert.equal((await end(CONSOLE_HOST, token)).status, 204);
  assert.deepEqual([await me(token), await me(other), await remembered(PLATFORM)], [401, 401, 1]);
  // At the end of the token nothing has to be remembered, and nobody gets in within the tolerance for clocks either.
  now = (ES256.issuedAt + 3600) * 1000 + 5000;
  assert.deepEqual([await remembered(PLATFORM), await me(token), await me(other)], [0, 401, 401]);
});
