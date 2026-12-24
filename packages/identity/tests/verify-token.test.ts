/**
 * Token verification. Two acceptance items of the work package live here: tokens that claim the
 * algorithm `none` are rejected, and so are algorithm-confusion tokens (a token whose header asks
 * for another kind of algorithm than the issuer's key is for, above all an HMAC keyed with the
 * issuer's public key).
 */
import { createManualClock, cryptoRegistry, type JoseAlgorithm } from '@ameen/kernel';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { checkIssuerConfig, createKeySource, verifyToken, type IssuerConfig } from '../src/index.js';
import { AUDIENCE, ISSUER, START, b64, rejectsWith, testIssuer } from './fakes.js';
import { TOKENS } from './fixtures/tokens.js';

const clock = createManualClock(START + 60_000);
const deps = { keys: createKeySource({ clock }), clock, crypto: cryptoRegistry };
const ed = testIssuer();
const ALL: JoseAlgorithm[] = ['RS256', 'PS256', 'ES256', 'EdDSA'];

function issuer(algorithms: readonly string[] = ['RS256'], keys: readonly object[] = [TOKENS.rsJwk, TOKENS.esJwk, ed.jwk], more: Partial<IssuerConfig> = {}): IssuerConfig {
  return checkIssuerConfig({ issuer: ISSUER, audiences: [AUDIENCE], algorithms, jwks: { keys }, subjectKind: 'staff', ...more });
}

const refused = (token: string, reason: string, config = issuer(), label = reason) => rejectsWith(verifyToken(deps, config, token), 'unauthenticated', reason, label);
const [rsHead, rsBody, rsSignature] = TOKENS.rs256.split('.') as [string, string, string];
const unsigned = (alg: unknown, signature = ''): string => `${b64(JSON.stringify({ alg, typ: 'JWT', kid: 'rs-1' }))}.${rsBody}.${signature}`;

describe('tokens that are accepted', () => {
  it('verifies a token under each algorithm the issuer is configured for', async () => {
    const rs = await verifyToken(deps, issuer(['RS256']), TOKENS.rs256);
    assert.deepEqual([rs.subject, rs.issuer, rs.algorithm, rs.keyId, rs.expiresAt], ['staff-alice', ISSUER, 'RS256', 'rs-1', START + 3_600_000]);
    assert.equal((await verifyToken(deps, issuer(['PS256']), TOKENS.ps256)).algorithm, 'PS256');
    assert.equal((await verifyToken(deps, issuer(['ES256']), TOKENS.es256)).algorithm, 'ES256');
    assert.equal((await verifyToken(deps, issuer(['EdDSA']), ed.mint())).subject, 'cust-7');
  });
});

describe('tokens that claim the algorithm "none" are rejected', () => {
  const spellings = ['none', 'None', 'NONE', 'nOnE', ' none', 'none ', 'none\u0000', ''];

  for (const alg of spellings) {
    it(`alg ${JSON.stringify(alg)} without a signature, with a real one and with junk`, async () => {
      for (const signature of ['', rsSignature, 'AAAA']) {
        const error = await rejectsWith(verifyToken(deps, issuer(ALL), unsigned(alg, signature)), 'unauthenticated', undefined, `${alg}/${signature.slice(0, 4)}`);
        assert.ok(['token_unsigned', 'algorithm_not_allowed', 'algorithm_missing'].includes(String(error.details?.['reason'])), String(error.details?.['reason']));
      }
    });
  }

  it('the algorithm check alone refuses it: a signature is not even looked for', async () => {
    // With a signature present the token passes the shape check, so only the allow-list stands between it and the claims.
    await refused(unsigned('none', rsSignature), 'algorithm_not_allowed', issuer(ALL));
    await refused(unsigned('none', 'AAAA'), 'algorithm_not_allowed', issuer(ALL));
  });

  it('the empty signature alone refuses it too', async () => {
    await refused(`${rsHead}.${rsBody}.`, 'token_unsigned');
    await refused(unsigned('none'), 'token_unsigned', issuer(ALL));
  });

  it('a header without alg, or with one that is not a text, is refused', async () => {
    for (const header of [{ typ: 'JWT', kid: 'rs-1' }, { alg: null, kid: 'rs-1' }, { alg: ['RS256'], kid: 'rs-1' }, { alg: 256, kid: 'rs-1' }]) {
      await refused(`${b64(JSON.stringify(header))}.${rsBody}.${rsSignature}`, 'algorithm_missing', issuer(ALL), JSON.stringify(header));
    }
  });

  it('no issuer can be configured to accept "none" or a symmetric algorithm', () => {
    for (const name of ['none', 'None', 'HS256', 'HS384', 'HS512', 'RS384', 'dir', '']) {
      assert.throws(() => issuer(['RS256', name]), { code: 'validation_failed' }, name);
    }
  });
});

describe('algorithm-confusion tokens are rejected', () => {
  const hmacTokens = ['hsWithRsaPem', 'hsWithRsaPkcs1Pem', 'hsWithRsaDer', 'hsWithRsaJwkText', 'hsWithRsaModulus', 'hsWithEcPem', 'hsWithEmptyKey'] as const;

  for (const name of hmacTokens) {
    it(`an HMAC token keyed with the issuer's public key: ${name}`, async () => {
      await refused(TOKENS[name], 'algorithm_not_allowed', issuer(ALL));
      await refused(TOKENS[name], 'algorithm_not_allowed', issuer(['RS256']));
    });
  }

  it('a valid token under an algorithm the issuer is not configured for', async () => {
    await refused(TOKENS.es256, 'algorithm_not_allowed', issuer(['RS256']));
    await refused(TOKENS.ps256, 'algorithm_not_allowed', issuer(['RS256']));
    await refused(TOKENS.rs256, 'algorithm_not_allowed', issuer(['PS256', 'ES256', 'EdDSA']));
    await refused(ed.mint(), 'algorithm_not_allowed', issuer(['RS256', 'ES256']));
  });

  it('a key of one type is never used for an algorithm of another, even when both are allowed', async () => {
    // The header says RS256 and names the EC key; the signature is a real ES256 one by that key. And the reverse.
    await refused(TOKENS.rsHeaderOverEcSignature, 'key_unusable', issuer(ALL));
    await refused(TOKENS.esHeaderOverRsSignature, 'key_unusable', issuer(ALL));
    // An Ed25519 token that names the RSA key, and an RSA token whose kid leads to an Ed25519 key.
    await refused(ed.mint({}, { kid: 'rs-1' }), 'key_unusable', issuer(ALL));
    await refused(TOKENS.rs256, 'key_unusable', issuer(ALL, [{ ...ed.jwk, kid: 'rs-1' }]));
  });

  it('a key published for one algorithm is not used for another of the same key type', async () => {
    const config = issuer(['RS256', 'PS256'], [{ ...TOKENS.rsJwk, alg: 'PS256' }]);
    await refused(TOKENS.rs256, 'key_unusable', config);
    assert.equal((await verifyToken(deps, config, TOKENS.ps256)).algorithm, 'PS256');
  });

  it('a token never brings or points to the key it is checked with', async () => {
    await refused(TOKENS.rsCarryingItsKey, 'key_in_token', issuer(ALL));
    await refused(TOKENS.rsPointingToItsKey, 'key_in_token', issuer(ALL));
    for (const member of ['jwk', 'jku', 'x5u', 'x5c']) await refused(ed.mint({}, { [member]: member === 'jwk' ? ed.jwk : 'https://attacker.example/k' }), 'key_in_token', issuer(ALL), member);
  });

  it('a header that names the algorithm twice is refused whole', async () => {
    await refused(TOKENS.rsWithRepeatedHeader, 'token_malformed', issuer(ALL));
  });
});

describe('the key', () => {
  it('kid is required, and must name a key of this issuer', async () => {
    await refused(TOKENS.rsWithoutKid, 'key_id_missing');
    await refused(ed.mint({}, { kid: '' }), 'key_id_missing', issuer(ALL));
    await refused(ed.mint({}, { kid: 7 }), 'key_id_missing', issuer(ALL));
    await refused(ed.mint({}, { kid: 'x'.repeat(257) }), 'key_id_missing', issuer(ALL));
    await refused(ed.mint({}, { kid: 'ed-2' }), 'key_unknown', issuer(ALL));
    await refused(TOKENS.rs256, 'key_unknown', issuer(['RS256'], [TOKENS.esJwk]));
  });

  it('a signature by another key, or over other content, is refused', async () => {
    await refused(TOKENS.rsSignedByAnotherKey, 'signature_invalid');
    const forged = b64(JSON.stringify({ ...TOKENS.claims, sub: 'staff-root' }));
    await refused(`${rsHead}.${forged}.${rsSignature}`, 'signature_invalid');
    await refused(testIssuer().mint(), 'signature_invalid', issuer(ALL));
    await refused(`${rsHead}.${rsBody}.${rsSignature.slice(0, -4)}AAAA`, 'signature_invalid');
  });

  it('critical extensions and other token types are refused', async () => {
    await refused(TOKENS.rsWithCritical, 'critical_header');
    await refused(TOKENS.rsOfAnotherType, 'token_type');
    await refused(ed.mint({}, { typ: 7 }), 'token_type', issuer(ALL));
    assert.ok(await verifyToken(deps, issuer(ALL), ed.mint({}, { typ: 'at+jwt' })));
    assert.ok(await verifyToken(deps, issuer(ALL), ed.mint({}, { typ: undefined })));
  });
});

describe('the claims', () => {
  const config = issuer(['EdDSA'], [ed.jwk], { authorizedParties: ['console'] });
  const now = (START + 60_000) / 1000;
  const table: [string, Record<string, unknown>, string | undefined][] = [
    ['as issued', {}, undefined],
    ['another issuer', { iss: 'https://id.demo-hotel.example' }, 'issuer_mismatch'],
    ['an issuer that differs by a slash', { iss: `${ISSUER}/` }, 'issuer_mismatch'],
    ['no issuer', { iss: undefined }, 'issuer_mismatch'],
    ['an issuer list', { iss: [ISSUER] }, 'issuer_mismatch'],
    ['another audience', { aud: 'someone-else' }, 'audience_mismatch'],
    ['one of several audiences', { aud: ['someone-else', AUDIENCE] }, undefined],
    ['no audience', { aud: undefined }, 'audience_invalid'],
    ['an empty audience list', { aud: [] }, 'audience_invalid'],
    ['an audience that is not a text', { aud: [AUDIENCE, 7] }, 'audience_invalid'],
    ['an accepted party', { azp: 'console' }, undefined],
    ['another party', { azp: 'other-app' }, 'party_not_authorized'],
    ['expired', { exp: now - 61 }, 'token_expired'],
    ['expired within the skew', { exp: now - 59 }, undefined],
    ['no expiry', { exp: undefined }, 'time_claim_invalid'],
    ['an expiry as text', { exp: String(now + 600) }, 'time_claim_invalid'],
    ['an expiry beyond time', { exp: 1e300 }, 'time_claim_invalid'],
    ['a negative expiry', { exp: -1 }, 'time_claim_invalid'],
    ['not yet valid', { nbf: now + 61 }, 'token_not_yet_valid'],
    ['not yet valid within the skew', { nbf: now + 59 }, undefined],
    ['nbf as text', { nbf: 'soon' }, 'time_claim_invalid'],
    ['issued in the future', { iat: now + 61, exp: now + 600 }, 'token_from_the_future'],
    ['no issue time', { iat: undefined }, 'time_claim_invalid'],
    ['issued too long ago', { iat: now - 86_400 - 61, exp: now + 600 }, 'token_too_old'],
    ['no subject', { sub: undefined }, 'subject_missing'],
    ['an empty subject', { sub: '' }, 'subject_missing'],
    ['a subject that is not a text', { sub: 7 }, 'subject_missing'],
    ['a subject too long', { sub: 'x'.repeat(257) }, 'subject_missing'],
  ];

  for (const [name, claims, reason] of table) {
    it(`${name}: ${reason ?? 'accepted'}`, async () => {
      if (reason === undefined) assert.ok(await verifyToken(deps, config, ed.mint(claims)));
      else await refused(ed.mint(claims), reason, config);
    });
  }

  it('the skew is the configured one and the oldest token too', async () => {
    const strict = issuer(['EdDSA'], [ed.jwk], { clockSkewSeconds: 0, maxTokenAgeSeconds: 300 });
    await refused(ed.mint({ exp: now }), 'token_expired', strict);
    await refused(ed.mint({ nbf: now + 1 }), 'token_not_yet_valid', strict);
    await refused(ed.mint({ iat: now - 301, exp: now + 60 }), 'token_too_old', strict);
    assert.ok(await verifyToken(deps, strict, ed.mint({ iat: now - 300, exp: now + 1 })));
    assert.throws(() => issuer(['EdDSA'], [ed.jwk], { clockSkewSeconds: 301 }), { code: 'validation_failed' });
  });

  it('a claim that is given twice is refused, even under a good signature', async () => {
    await refused(TOKENS.rsWithRepeatedClaim, 'token_malformed');
    await refused(ed.sign('{"alg":"EdDSA","kid":"ed-1"}', `{"iss":"${ISSUER}","iss":"x","aud":"${AUDIENCE}","sub":"a","iat":${now},"exp":${now + 9}}`), 'token_malformed', issuer(ALL));
  });

  it('no claim is believed before the signature is checked', async () => {
    // Everything is wrong with this token; what is reported is the signature.
    const body = b64(JSON.stringify({ iss: 'x', aud: 'y', exp: 1 }));
    await refused(`${rsHead}.${body}.${rsSignature}`, 'signature_invalid');
  });
});
