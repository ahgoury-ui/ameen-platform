import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { decodeToken, MAX_TOKEN_CHARS } from '../src/index.js';
import { unverifiedIssuer } from '../src/jwt.js';
import { parseStrictJson } from '../src/strict-json.js';
import { b64, rejectsWith } from './fakes.js';
import { TOKENS } from './fixtures/tokens.js';

const BOUNDS = { maxDepth: 4, maxValues: 20 };
const token = (header: string, payload: string, signature = 'AAAA'): string => `${b64(header)}.${b64(payload)}.${signature}`;

describe('strict JSON', () => {
  it('reads what JSON.parse reads', () => {
    for (const text of ['{}', '[]', '{"a":1,"b":[true,false,null],"c":{"d":"e\\u00e9\\n"}}', ' { "n" : -1.5e3 } ', '"x"', '0']) {
      assert.equal(JSON.stringify(parseStrictJson(text, BOUNDS)), JSON.stringify(JSON.parse(text)), text);
    }
  });

  it('refuses a member name given twice, at any depth and in any spelling', () => {
    for (const text of ['{"a":1,"a":2}', '{"x":{"a":1,"a":1}}', '[{"a":1,"a":2}]', '{"a":1,"\\u0061":2}', '{"__proto__":1,"__proto__":2}']) {
      assert.throws(() => parseStrictJson(text, BOUNDS), { code: 'validation_failed' }, text);
    }
  });

  it('refuses what is not JSON, and what is too deep or too large', () => {
    for (const text of ['', '{', '{"a":}', "{'a':1}", '{"a":1,}', '[1 2]', '01', '1.', 'NaN', '{"a":1}x', '"\u0001"', '"\\x41"', 'tru']) {
      assert.throws(() => parseStrictJson(text, BOUNDS), { code: 'validation_failed' }, text);
    }
    assert.throws(() => parseStrictJson('[[[[[1]]]]]', BOUNDS), { code: 'validation_failed' });
    assert.throws(() => parseStrictJson(`[${'1,'.repeat(30)}1]`, BOUNDS), { code: 'validation_failed' });
    assert.throws(() => parseStrictJson('['.repeat(100_000), BOUNDS), { code: 'validation_failed' });
  });

  it('makes objects that inherit nothing', () => {
    const parsed = parseStrictJson('{"__proto__":{"admin":true},"constructor":1}', BOUNDS) as Record<string, unknown>;
    assert.equal(Object.getPrototypeOf(parsed), null);
    assert.equal(({} as Record<string, unknown>)['admin'], undefined);
    assert.equal(parsed['constructor'], 1);
  });
});

describe('reading a token', () => {
  it('splits a token and keeps the signed bytes as they came', () => {
    const decoded = decodeToken(TOKENS.rs256);
    assert.equal(decoded.header['alg'], 'RS256');
    assert.equal(decoded.claims['sub'], 'staff-alice');
    assert.equal(`${decoded.signingInput}.${decoded.signature}`, TOKENS.rs256);
    assert.equal(unverifiedIssuer(TOKENS.rs256), TOKENS.claims.iss);
  });

  it('refuses anything that is not three base64url segments of the right kind', async () => {
    const good = '{"alg":"RS256"}';
    const cases: [string, string, string][] = [
      ['nothing', '', 'token_malformed'],
      ['two segments', `${b64(good)}.${b64('{}')}`, 'token_malformed'],
      ['five segments, as an encrypted token has', 'a.b.c.d.e', 'token_malformed'],
      ['no signature', `${b64(good)}.${b64('{}')}.`, 'token_unsigned'],
      ['padding', `${b64(good)}=.${b64('{}')}.AAAA`, 'token_malformed'],
      ['base64 that is not base64url', `${b64(good)}.${b64('{}')}.AA+/`, 'token_malformed'],
      ['a segment with spare bits', `${b64(good)}.${b64('{}')}.AAB`, 'token_malformed'],
      ['white space', ` ${b64(good)}.${b64('{}')}.AAAA`, 'token_malformed'],
      ['a header that is not an object', token('[1]', '{}'), 'token_malformed'],
      ['a payload that is not an object', token(good, '"text"'), 'token_malformed'],
      ['a payload that is not JSON', token(good, 'hello'), 'token_malformed'],
      ['a payload that is not UTF-8', `${b64(good)}.${b64(new Uint8Array([0x7b, 0xff, 0x7d]))}.AAAA`, 'token_malformed'],
      ['a header nested too deep', token('{"a":{"b":{"c":{"d":1}}}}', '{}'), 'token_malformed'],
      ['a payload nested too deep', token(good, `{"a":${'['.repeat(9)}${']'.repeat(9)}}`), 'token_malformed'],
      ['a payload with too many values', token(good, JSON.stringify({ a: Array.from({ length: 600 }, () => 1) })), 'token_malformed'],
      ['a token too large', token(good, JSON.stringify({ a: 'x'.repeat(MAX_TOKEN_CHARS) })), 'token_too_large'],
    ];
    for (const [name, text, reason] of cases) await rejectsWith(() => decodeToken(text), 'unauthenticated', reason, name);
    await rejectsWith(() => decodeToken(7 as unknown as string), 'unauthenticated', 'token_malformed');
  });

  it('refuses a token that names no issuer', async () => {
    for (const payload of ['{}', '{"iss":7}', '{"iss":""}', `{"iss":"${'x'.repeat(513)}"}`]) await rejectsWith(() => unverifiedIssuer(token('{"alg":"RS256"}', payload)), 'unauthenticated', 'issuer_missing', payload);
  });
});
