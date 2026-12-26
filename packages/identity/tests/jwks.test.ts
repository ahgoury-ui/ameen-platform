/** The cache of issuers' keys: how often an issuer is asked, and what happens when it does not answer. No network: the fetcher is a fake. */
import { createManualClock, tenantScope, withTenant, tryCurrentTenantContext } from '@ameen/kernel';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { checkIssuerConfig, createFetchKeySetFetcher, createKeySource, type IssuerConfig } from '../src/index.js';
import { AUDIENCE, BANK, HOUR, ISSUER, MINUTE, START, rejectsWith, tenant, testIssuer } from './fakes.js';

const URI = 'https://id.demo-bank.example/keys';
const config: IssuerConfig = checkIssuerConfig({ issuer: ISSUER, audiences: [AUDIENCE], algorithms: ['EdDSA'], jwksUri: URI, subjectKind: 'customer' });
const first = testIssuer('ed-1');
const second = testIssuer('ed-2');

function setup(options: { freshMs?: number; minRefreshMs?: number; maxStaleMs?: number } = {}) {
  const clock = createManualClock(START);
  const state = { fetches: [] as string[], keys: [first.jwk] as unknown[], down: false, body: undefined as string | undefined, inTenant: [] as boolean[] };
  const fetcher = async (uri: string): Promise<string> => {
    state.fetches.push(uri);
    state.inTenant.push(tryCurrentTenantContext() !== undefined);
    await new Promise((resolve) => setImmediate(resolve));
    if (state.down) throw new Error('connection refused');
    return state.body ?? JSON.stringify({ keys: state.keys });
  };
  return { clock, state, source: createKeySource({ fetcher, clock, ...options }) };
}

describe('the key cache', () => {
  it('fetches once and then answers from memory for an hour', async () => {
    const { clock, state, source } = setup();
    assert.equal((await source.keysFor(config, 'ed-1')).length, 1);
    clock.advance(59 * MINUTE);
    assert.equal((await source.keysFor(config, 'ed-1')).length, 1);
    assert.equal(state.fetches.length, 1);
    clock.advance(MINUTE);
    await source.keysFor(config, 'ed-1');
    assert.deepEqual(state.fetches, [URI, URI]);
  });

  it('asks again for a key id it has not seen, but at most once a minute whatever arrives', async () => {
    const { clock, state, source } = setup();
    await source.keysFor(config, 'ed-1');
    clock.advance(MINUTE);
    state.keys = [first.jwk, second.jwk];
    assert.equal((await source.keysFor(config, 'ed-2')).length, 1, 'a rotated key is found without waiting for the hour');
    assert.equal(state.fetches.length, 2);
    for (let i = 0; i < 50; i += 1) assert.deepEqual(await source.keysFor(config, `unknown-${i}`), []);
    assert.equal(state.fetches.length, 2, 'unknown key ids do not make the platform call the issuer');
    clock.advance(MINUTE);
    await source.keysFor(config, 'unknown-again');
    assert.equal(state.fetches.length, 3);
  });

  it('makes one fetch for requests that arrive together', async () => {
    const { state, source } = setup();
    const all = await Promise.all(Array.from({ length: 20 }, () => source.keysFor(config, 'ed-1')));
    assert.ok(all.every((keys) => keys.length === 1));
    assert.equal(state.fetches.length, 1);
  });

  it('with no keys and no answer, refuses as unavailable, and does not hammer the issuer', async () => {
    const { clock, state, source } = setup();
    state.down = true;
    await rejectsWith(source.keysFor(config, 'ed-1'), 'unavailable');
    await rejectsWith(source.keysFor(config, 'ed-1'), 'unavailable');
    assert.equal(state.fetches.length, 1, 'a failed fetch counts against the rate as well');
    clock.advance(MINUTE);
    state.down = false;
    assert.equal((await source.keysFor(config, 'ed-1')).length, 1);
  });

  it('keeps using the keys it has while the issuer is down, for a day and no longer', async () => {
    const { clock, state, source } = setup();
    await source.keysFor(config, 'ed-1');
    state.down = true;
    clock.advance(23 * HOUR);
    assert.equal((await source.keysFor(config, 'ed-1')).length, 1);
    clock.advance(HOUR);
    await rejectsWith(source.keysFor(config, 'ed-1'), 'unavailable');
    state.down = false;
    clock.advance(MINUTE);
    assert.equal((await source.keysFor(config, 'ed-1')).length, 1);
  });

  it('treats a document that is not a key set as no answer', async () => {
    for (const body of ['not json', '{"keys":"x"}', '{"keys":[],"keys":[]}', JSON.stringify({ keys: Array.from({ length: 65 }, (_, i) => ({ kid: `k${i}` })) }), `{"keys":[],"pad":"${'x'.repeat(70_000)}"}`]) {
      const { state, source } = setup();
      state.body = body;
      await rejectsWith(source.keysFor(config, 'ed-1'), 'unavailable', undefined, body.slice(0, 20));
    }
  });

  it('leaves out keys without a kid, and returns all that share one', async () => {
    const { state, source } = setup();
    state.keys = [{ kty: 'OKP' }, { ...first.jwk }, { ...second.jwk, kid: 'ed-1' }, 'junk'];
    assert.equal((await source.keysFor(config, 'ed-1')).length, 2);
  });

  it('fetches in no tenant\'s flow, whoever asks', async () => {
    const { state, source } = setup();
    await withTenant(tenant(BANK), () => source.keysFor(config, 'ed-1'));
    assert.deepEqual(state.inTenant, [false]);
    assert.ok(tenantScope(BANK));
  });

  it('has no keys for an address when no fetcher is configured', async () => {
    await rejectsWith(createKeySource({ clock: createManualClock(START) }).keysFor(config, 'ed-1'), 'unavailable');
  });

  it('reads inline keys without any fetch', async () => {
    const { state, source } = setup();
    const inline = checkIssuerConfig({ issuer: ISSUER, audiences: [AUDIENCE], algorithms: ['EdDSA'], jwks: { keys: [first.jwk] }, subjectKind: 'customer' });
    assert.equal((await source.keysFor(inline, 'ed-1')).length, 1);
    assert.deepEqual(await source.keysFor(inline, 'ed-2'), []);
    assert.equal(state.fetches.length, 0);
  });
});

describe('the fetcher on fetch', () => {
  const answer = (body: string, status = 200): Response => new Response(body, { status });

  it('asks for the document without redirects or credentials, and returns its text', async () => {
    const seen: [string, RequestInit][] = [];
    const fetcher = createFetchKeySetFetcher({ fetch: (async (uri: string, init: RequestInit) => (seen.push([uri, init]), answer('{"keys":[]}'))) as unknown as typeof fetch });
    assert.equal(await fetcher(URI), '{"keys":[]}');
    assert.equal(seen[0]?.[0], URI);
    assert.equal(seen[0]?.[1].redirect, 'error');
    assert.equal(seen[0]?.[1].credentials, 'omit');
    assert.ok(seen[0]?.[1].signal instanceof AbortSignal);
  });

  it('refuses another status, a body too large, and any address that is not https', async () => {
    const fetching = (response: Response) => createFetchKeySetFetcher({ fetch: (async () => response) as unknown as typeof fetch });
    await rejectsWith(fetching(answer('{}', 404))(URI), 'unavailable');
    await rejectsWith(fetching(answer('{}', 302))(URI), 'unavailable');
    await rejectsWith(fetching(answer('x'.repeat(70_000)))(URI), 'unavailable');
    let called = 0;
    const counting = createFetchKeySetFetcher({ fetch: (async () => ((called += 1), answer('{}'))) as unknown as typeof fetch });
    for (const uri of ['http://id.demo-bank.example/keys', 'file:///etc/keys', 'https://user:pw@id.demo-bank.example/keys', 'not a url']) await rejectsWith(counting(uri), 'validation_failed', undefined, uri);
    assert.equal(called, 0);
  });
});

describe('issuer configuration', () => {
  const base = { issuer: ISSUER, audiences: [AUDIENCE], algorithms: ['RS256'], jwksUri: URI, subjectKind: 'staff' };

  it('accepts a complete configuration and refuses anything unknown, missing or out of range', () => {
    assert.equal(checkIssuerConfig(base).issuer, ISSUER);
    const bad: Record<string, unknown>[] = [
      { ...base, issuer: '' },
      { ...base, audiences: [] },
      { ...base, algorithms: [] },
      { ...base, jwksUri: 'http://id.demo-bank.example/keys' },
      { ...base, jwksUri: undefined },
      { ...base, jwks: { keys: [first.jwk] } },
      { ...base, jwksUri: undefined, jwks: { keys: [] } },
      { ...base, jwksUri: undefined, jwks: { keys: [{ kty: 'OKP' }] } },
      { ...base, jwksUri: undefined, jwks: { keys: [{ ...first.jwk, d: 'private' }] } },
      { ...base, jwksUri: undefined, jwks: { keys: [{ kty: 'oct', kid: 'k', k: 'c2VjcmV0' }] } },
      { ...base, subjectKind: 'system' },
      { ...base, subjectKind: 'agent' },
      { ...base, authLevel: 'anonymous' },
      { ...base, clockSkewSeconds: -1 },
      { ...base, maxTokenAgeSeconds: 1 },
      { ...base, roleMap: { admins: 'Not A Role' } },
      { ...base, roleClaim: 'a b' },
      { ...base, labelClaim: 'a b' },
      { ...base, labelMap: { all: 'public' } },
      { ...base, labelMap: { all: 'of|staff' } },
      { ...base, secret: 'x' },
    ];
    for (const input of bad) assert.throws(() => checkIssuerConfig(input), { code: 'validation_failed' }, JSON.stringify(input).slice(0, 200));
    for (const input of [null, 'text', [], 7]) assert.throws(() => checkIssuerConfig(input), { code: 'validation_failed' });
  });
});
