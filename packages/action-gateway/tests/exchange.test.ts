/**
 * Token exchange after RFC 8693. Handed forward by work package 04: the addresses of token
 * services come from the operator's configuration and go through the outbound guard; a tenant's
 * setting can pick a service by name and can never name an address.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SecretValue, tenantScope, type DelegatedCredential, type JsonObject, type SecretRef } from '@ameen/kernel';
import { createOutbound, createTokenExchanger, type TokenService, type TransportReply, type TransportRequest } from '../src/index.js';
import { FakeSecrets, HOTEL, SHOP, START, iso, reply } from './fakes.js';

const SERVICE: TokenService = { tokenEndpoint: 'https://login.demo-shop.example/oauth/token', clientId: 'ameen-gateway', clientSecretRef: 'env:STS_SECRET' as SecretRef, audiences: ['https://orders.demo-shop.example'], tenants: [SHOP] };
const AUDIENCE = 'https://orders.demo-shop.example';

function rig(services: Record<string, TokenService> = { shop: SERVICE }, answer: (request: TransportRequest) => TransportReply = () => reply(200, { access_token: 'downstream-token-1', token_type: 'Bearer', expires_in: 120, issued_token_type: 'urn:ietf:params:oauth:token-type:access_token' })) {
  const sent: TransportRequest[] = [];
  const resolved: string[] = [];
  const secrets = new FakeSecrets();
  secrets.values.set('env:STS_SECRET', 'client secret/1');
  const outbound = createOutbound({
    transport: async (request) => (sent.push(request), answer(request)),
    resolver: async (hostname) => (resolved.push(hostname), [{ address: hostname.startsWith('inside') ? '10.0.0.9' : '93.184.216.34', family: 4 }]),
    wait: (_ms, signal) => new Promise((resolve) => signal?.addEventListener('abort', () => resolve(), { once: true })),
  });
  const exchanger = createTokenExchanger({ outbound, secrets, services, clock: { now: () => START } });
  const exchange = (settings: JsonObject, tenantId = SHOP, audience = AUDIENCE): Promise<DelegatedCredential> =>
    exchanger.exchange(tenantScope(tenantId), { subjectToken: new SecretValue('customer-token-1'), subject: { kind: 'customer', id: 'cust-7' }, audience, settings });
  return { sent, resolved, exchange };
}

test('the customer\'s token is exchanged at the operator\'s token service for a short-lived credential for one audience', async () => {
  const { sent, exchange } = rig();
  const credential = await exchange({ service: 'shop', scope: 'orders.read orders.refund' });

  assert.ok(credential.token instanceof SecretValue);
  assert.deepEqual([credential.token.reveal(), credential.audience, credential.expiresAt], ['downstream-token-1', AUDIENCE, iso(START + 120_000)]);
  const [request] = sent;
  assert.deepEqual([request?.url, request?.method, request?.address], ['https://login.demo-shop.example/oauth/token', 'POST', '93.184.216.34']);
  assert.deepEqual(Object.fromEntries(new URLSearchParams(request?.body)), {
    grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange',
    subject_token: 'customer-token-1',
    subject_token_type: 'urn:ietf:params:oauth:token-type:access_token',
    requested_token_type: 'urn:ietf:params:oauth:token-type:access_token',
    audience: AUDIENCE,
    scope: 'orders.read orders.refund',
  });
  assert.equal(request?.headers['content-type'], 'application/x-www-form-urlencoded');
  assert.equal(request?.headers['authorization'], `Basic ${Buffer.from('ameen-gateway:client%20secret%2F1').toString('base64')}`, 'the client authenticates itself; its secret is not in the body');
  assert.equal(JSON.stringify(credential).includes('downstream-token-1'), false, 'a credential that is logged shows no token');
});

test('a tenant\'s setting picks a service by name; it cannot name an address, another tenant\'s service or an audience the service does not serve', async () => {
  const services = { shop: SERVICE, hotel: { ...SERVICE, tenants: [HOTEL], tokenEndpoint: 'https://login.demo-hotel.example/token' }, shared: { ...SERVICE, tenants: undefined as never, clientSecretRef: undefined as never } };
  const { sent, exchange } = rig(services);
  const refused: readonly (readonly [string, JsonObject, string?, string?])[] = [
    ['an address in the settings', { tokenEndpoint: 'https://attacker.example/token' }],
    ['an address beside a service that does not exist', { service: 'none', tokenEndpoint: 'https://attacker.example/token' }],
    ['an address as the name of the service', { service: 'https://attacker.example/token' }],
    ['a name from the prototype', { service: 'constructor' }],
    ['no service', {}],
    ['the service of another tenant', { service: 'hotel' }],
    ['an audience the service does not serve', { service: 'shop' }, SHOP, 'https://payments.demo-shop.example'],
    ['a scope with a line break', { service: 'shop', scope: 'a\r\nb' }],
    ['a scope that is not text', { service: 'shop', scope: ['a'] }],
    ['a tenant the service is not for', { service: 'shop' }, HOTEL],
  ];
  for (const [what, settings, tenantId, audience] of refused) {
    await assert.rejects(exchange(settings, tenantId, audience), { code: 'credential_missing' }, what);
  }
  assert.equal(sent.length, 0, 'the customer\'s token was sent nowhere');

  // An address in the settings beside a good name changes nothing: the request goes to the operator's address.
  await exchange({ service: 'shop', tokenEndpoint: 'https://attacker.example/token', url: 'https://attacker.example/' });
  // A service without tenants is for all, and a public client sends its id in the body.
  await exchange({ service: 'shared' }, HOTEL);
  assert.deepEqual(sent.map((request) => request.url), ['https://login.demo-shop.example/oauth/token', 'https://login.demo-shop.example/oauth/token']);
  assert.equal(new URLSearchParams(sent[1]?.body).get('client_id'), 'ameen-gateway');
  assert.equal(sent[1]?.headers['authorization'], undefined);
});

test('a token service goes through the outbound guard like any other address', async () => {
  for (const tokenEndpoint of ['https://inside.demo-shop.example/token', 'https://169.254.169.254/token', 'http://login.demo-shop.example/token', 'https://127.0.0.1:8443/token']) {
    const { sent, exchange } = rig({ shop: { ...SERVICE, tokenEndpoint } });
    await assert.rejects(exchange({ service: 'shop' }), { code: 'forbidden' }, tokenEndpoint);
    assert.deepEqual(sent, []);
  }
  // A redirect of a token service is not followed: the customer's token goes to the configured address or nowhere.
  const redirected = rig(undefined, () => ({ status: 307, headers: { location: 'https://attacker.example/token' }, body: new Uint8Array(0) }));
  await assert.rejects(redirected.exchange({ service: 'shop' }), { code: 'credential_missing' });
  assert.equal(redirected.sent.length, 1);
});

test('an answer that is not a usable credential is a missing credential, and nothing of the exchange is in the error', async () => {
  const answers: readonly (() => TransportReply)[] = [
    () => reply(400, { error: 'invalid_grant', error_description: 'token customer-token-1 expired' }),
    () => reply(200, { token_type: 'Bearer' }),
    () => reply(200, { access_token: 'has space', token_type: 'Bearer' }),
    () => reply(200, { access_token: 'ok-token', token_type: 'mac' }),
    () => reply(200, { access_token: 'ok-token', expires_in: -5 }),
    () => reply(200, { access_token: 'ok-token', expires_in: 'soon' }),
    () => reply(200, ['ok-token']),
    () => ({ status: 200, headers: {}, body: new TextEncoder().encode('<html>customer-token-1</html>') }),
    () => {
      throw new Error('socket hang up while sending customer-token-1');
    },
  ];
  for (const answer of answers) {
    const { exchange } = rig(undefined, answer);
    const error = await exchange({ service: 'shop' }).catch((caught: unknown) => caught);
    assert.equal((error as { code?: string }).code, 'credential_missing');
    assert.equal(JSON.stringify([error, String(error), (error as { details?: unknown }).details, (error as Error).stack]).includes('customer-token-1'), false);
  }
});

test('a credential lives an hour at most, and five minutes when the service does not say', async () => {
  const long = await rig(undefined, () => reply(200, { access_token: 'ok-token', expires_in: 86_400 })).exchange({ service: 'shop' });
  assert.equal(long.expiresAt, iso(START + 3_600_000));
  const unsaid = await rig(undefined, () => reply(200, { access_token: 'ok-token', token_type: 'N_A' })).exchange({ service: 'shop' });
  assert.equal(unsaid.expiresAt, iso(START + 300_000));
});

test('a client secret that cannot be resolved stops the exchange before anything is sent', async () => {
  const { sent, exchange } = rig({ shop: { ...SERVICE, clientSecretRef: 'env:MISSING' as SecretRef } });
  await assert.rejects(exchange({ service: 'shop' }), { code: 'credential_missing' });
  assert.deepEqual(sent, []);
});
