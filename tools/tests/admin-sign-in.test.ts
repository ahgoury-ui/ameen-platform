/** How staff sign in to the console in a browser: the code flow with PKCE, a cookie no script reads, and what a page of somebody else's cannot do with it. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cryptoRegistry } from '@ameen/kernel';
import type { TransportReply, TransportRequest } from '@ameen/action-gateway';
import { createDemoStaff, CONSOLE_HOST } from '../lib/demo-staff.mjs';
import { send, type Answer } from '../lib/http-client.mjs';
import { adminWorld, hostOf, type AdminWorld } from './admin-helpers.js';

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
  for (const headers of [{}, { origin }, { 'x-ameen-console': '1' }, { 'x-ameen-console': '1', origin: 'https://evil.example' }, { 'x-ameen-console': '1', origin: 'null' }, { 'x-ameen-console': '1', origin, 'sec-fetch-site': 'same-site' }] as Record<string, string>[]) assert.equal((await write(headers)).status, 403, JSON.stringify(headers));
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
    assert.deepEqual([answer.status, answer.headers.location], [303, '/admin?sign-in=failed'], what);
    assert.equal(cookieOf(answer, SESSION), `${SESSION}=`, what);
  }
  assert.equal((await get('/admin/session/start?issuer=https://evil.example')).status, 404, 'only to an issuer this tenant has');
  assert.doesNotMatch(JSON.stringify(world.log), new RegExp(good().split('.')[2] as string));
});
