/**
 * A check of a credential that breaks is no refusal of the credential. Nobody is signed in, the caller is told to come
 * again, and the record says that the check failed: so a fault of the platform is neither shown as a wrong password
 * nor counted against the address as a failed sign-in. What a caller sends still never becomes such a fault.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ADMIN, AUDIENCE, BANK, ISSUER, OPERATOR, b64, fixture, rejectsWith, secret, testIssuer, type Fixture } from './fakes.js';

const customers = testIssuer('cust-1');
const bearer = (token: string) => ({ kind: 'bearer' as const, token: secret(token) });
const BROKEN = 'the pool of the fake database has no connection left';

async function setup(): Promise<Fixture & { readonly key: ReturnType<typeof secret> }> {
  const f = fixture();
  await f.issuers.put(f.bank, { issuer: ISSUER, audiences: [AUDIENCE], algorithms: ['EdDSA'], jwks: { keys: [customers.jwk] }, subjectKind: 'customer' }, OPERATOR);
  const { key } = await f.apiKeys.issue(f.bank, { name: 'website', by: ADMIN });
  f.ledger.entries.length = 0;
  return { ...f, key };
}

/** The storage breaks in a way nobody foresaw: with an error that is none of the platform's. */
const breakStorage = (f: Fixture): void => {
  f.storage.before = async () => {
    throw new TypeError(BROKEN);
  };
};

describe('a check that breaks', () => {
  for (const [what, credential] of [['a key', (f: Awaited<ReturnType<typeof setup>>) => ({ kind: 'api_key' as const, key: f.key })], ['a token', () => bearer(customers.mint())]] as const) {
    it(`of ${what}, in a tenant that is known: unavailable, recorded as a check that failed, and not as a credential that was refused`, async () => {
      const f = await setup();
      const given = credential(f);
      assert.equal((await f.authenticate(f.bank, given)).tenantId, BANK, 'the credential is good');
      breakStorage(f);
      const error = await rejectsWith(f.authenticate(f.bank, given), 'unavailable', 'check_failed');
      assert.equal(error.retryable, true);
      assert.ok(!error.message.includes(BROKEN) && !JSON.stringify(error.details).includes(BROKEN), 'what broke is told to nobody outside');
      assert.equal((error.cause as Error).message, BROKEN, 'and kept for the log');
      f.storage.before = undefined;
      const refusals = f.ledger.entries.filter((entry) => entry.type === 'identity.authentication.refused');
      assert.deepEqual(refusals.map((entry) => [entry.data?.['reason'], entry.data?.['code']]), [['check_failed', 'unavailable']]);
      assert.equal((await f.authenticate(f.bank, given)).tenantId, BANK, 'nothing is held against the credential afterwards');
    });

    it(`of ${what}, where the tenant is looked for: unavailable, and recorded so`, async () => {
      const f = await setup();
      const given = credential(f);
      assert.equal(await f.resolveTenant({ credential: given }), BANK);
      breakStorage(f);
      await rejectsWith(f.resolveTenant({ credential: given }), 'unavailable', 'check_failed');
      f.storage.before = undefined;
      await f.settled();
      const refusals = f.ledger.entries.filter((entry) => entry.type === 'identity.tenant.refused');
      assert.deepEqual(refusals.map((entry) => [entry.data?.['reason'], entry.data?.['code']]), [['check_failed', 'unavailable']]);
    });
  }

  it('is never what a caller can bring about: whatever is sent as a credential is refused as a credential', async () => {
    const f = await setup();
    const text = f.key.reveal();
    const part = (value: unknown): string => b64(JSON.stringify(value));
    const sent: unknown[] = [
      ...['', '.', '..', '...', 'a.b.c', '\u0000.\u0000.\u0000', `${part(null)}.${part(null)}.x`, `${part([])}.${part({})}.x`, `${part({ alg: 'EdDSA' })}.${part('text')}.x`, `${b64('{')}.${b64('}')}.x`,
        `${part({ alg: 'EdDSA', kid: { toString: 1 } })}.${part({ iss: ISSUER })}.x`, `${part({ alg: 'EdDSA', kid: 'cust-1' })}.${part({ iss: { a: 1 }, aud: 7, sub: [], exp: 'soon' })}.x`,
        `${part({ alg: 'EdDSA', kid: 'cust-1' })}.${part({ iss: ISSUER, aud: AUDIENCE, sub: 'cust-7', exp: 1e400 })}.${'A'.repeat(86)}`, `{"__proto__":1}.${part({})}.x`, 'x'.repeat(100_000), customers.mint().slice(0, -3), `${customers.mint()}=`,
        customers.mint({ sub: 7 }), customers.mint({ sub: '' }), customers.mint({ exp: 'never' }), customers.mint({ aud: null }), customers.mint({}, { alg: 'none' }), customers.mint({}, { kid: 7 }), customers.mint({}, { crit: ['x'] }),
      ].map(bearer),
      ...['', 'hello', text.slice(0, 12), `${text}.`, text.replace(BANK, '..'), text.replace(BANK, '__proto__'), text.replace(/[^_.]/g, '\u0661'), `${text}\u0000`, text.toUpperCase(), 'x'.repeat(100_000)].map((key) => ({ kind: 'api_key', key: secret(key) })),
      { kind: 'api_key' }, { kind: 'bearer' }, { kind: 'bearer', token: { reveal: 1 } }, { kind: 'api_key', key: null }, { kind: {} }, null, 7, 'bearer', [],
    ];
    for (const [index, credential] of sent.entries()) {
      await rejectsWith(f.authenticate(f.bank, credential as never), 'unauthenticated', undefined, `authenticate ${index}`);
      await rejectsWith(f.resolveTenant({ credential } as never), 'unauthenticated', undefined, `resolve ${index}`);
    }
  });
});
