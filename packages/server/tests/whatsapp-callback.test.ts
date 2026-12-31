/** The way back from the identity provider of the customers, with everything around it made up: what this step checks itself, whoever else checks it as well. Decision 0124. */
import assert from 'node:assert/strict';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { test } from 'node:test';
import { createManualClock, cryptoRegistry, tenantScope } from '@ameen/kernel';
import { createWhatsAppHttp, type WhatsAppHttpOptions } from '../src/http/whatsapp.js';

const ISSUER = 'https://sign-in.demo-shop.example';
const part = (value: object): string => Buffer.from(JSON.stringify(value)).toString('base64url');

/** An identity service that takes any token for one of a customer, and a link that was begun with. */
async function back(claims: object, query: Record<string, string> = {}): Promise<{ readonly status: number; readonly arrived: number }> {
  let [status, arrived] = [0, 0];
  const flow = { state: 'the-state', nonce: 'the-nonce', verifier: 'v', issuer: ISSUER };
  const token = `${part({ alg: 'EdDSA', kid: 'k' })}.${part({ sub: 'cust-1', iss: ISSUER, nonce: 'the-nonce', ...claims })}.${Buffer.from('s').toString('base64url')}`;
  const options = {
    entrance: { arriveAtHost: async () => ({ host: 'demo-shop.localhost', address: '203.0.113.1', scope: tenantScope('demo-shop'), tenant: { id: 'demo-shop' } }) },
    whatsapp: { signing: { open: async () => ({ link: { flow }, person: { locale: 'en', to: {} } }), arrive: async () => ((arrived += 1), '12345678') } },
    identity: { customerSignInIssuers: async () => [{ issuer: ISSUER, signIn: { clientId: 'c', authorizationEndpoint: `${ISSUER}/a`, tokenEndpoint: `${ISSUER}/t` } }], authenticate: async () => ({ kind: 'customer', id: 'cust-1', authLevel: 'authenticated' }) },
    outbound: { check: async () => ({}), send: async () => ({ status: 200, headers: {}, body: new TextEncoder().encode(JSON.stringify({ id_token: token })) }) },
    refusals: { note: () => undefined }, crypto: cryptoRegistry, clock: createManualClock(0), log: () => undefined, bodyMs: 1000, production: false,
  } as unknown as WhatsAppHttpOptions;
  const response = { writeHead: (code: number) => void (status = code), end: () => undefined } as unknown as ServerResponse;
  const url = new URL(`http://demo-shop.localhost/v1/whatsapp/callback?${new URLSearchParams({ code: 'x', state: 'the-state', ...query })}`);
  await createWhatsAppHttp(options).serve({ method: 'GET', headers: { cookie: 'ameen_line=a-code-of-more-than-twenty-letters' } } as unknown as IncomingMessage, response, url, () => undefined);
  return { status, arrived };
}

test('the callback of a sign-in takes only a token of the issuer it was begun at, made for this very sign-in, also when the identity service would take any', async () => {
  assert.deepEqual(await back({}), { status: 200, arrived: 1 });
  assert.deepEqual(await back({}, { iss: ISSUER }), { status: 200, arrived: 1 });
  for (const [claims, query] of [[{ iss: 'https://other.example' }, {}], [{ nonce: 'of-another' }, {}], [{ nonce: undefined }, {}], [{}, { iss: 'https://other.example' }], [{}, { state: 'another' }], [{}, { code: '' }]] as const) assert.deepEqual(await back(claims, query as Record<string, string>), { status: 404, arrived: 0 }, JSON.stringify([claims, query]));
});
