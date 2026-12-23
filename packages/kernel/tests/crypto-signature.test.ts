import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  createCryptoRegistry,
  cryptoRegistry as c,
  type CompositeSignature,
  type Signature,
  type SignatureAlgorithm,
} from '../src/index.js';
import { assertCode, b64u, flip, fromB64u, hex, postQuantumExpected, toHex } from './helpers.js';

const ED25519_PKCS8_PREFIX = '302e020100300506032b657004220420';
const ED25519_SPKI_PREFIX = '302a300506032b6570032100';

test('signature: RFC 8032 Ed25519 test vector 1', () => {
  const seed = '9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60';
  const publicBytes = 'd75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a';
  const privateKey = c.importPrivateKey({ alg: 'ed25519', kid: 'rfc8032-1', pkcs8: b64u(hex(ED25519_PKCS8_PREFIX + seed)) });
  const publicKey = c.importPublicKey({ alg: 'ed25519', kid: 'rfc8032-1', spki: b64u(hex(ED25519_SPKI_PREFIX + publicBytes)) });
  const signature = c.sign(privateKey, new Uint8Array(0));
  assert.equal(
    toHex(fromB64u(signature.value)),
    'e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b',
  );
  c.verify(signature, new Uint8Array(0), publicKey);
  assert.equal(c.exportPublicKey(c.publicKeyOf(privateKey)).spki, b64u(hex(ED25519_SPKI_PREFIX + publicBytes)));
});

test('signature: Ed25519 round trip, tagged output, tamper and wrong key', () => {
  const pair = c.generateSigningKeyPair('ed25519');
  const signature = c.sign(pair.privateKey, 'checkpoint 17');
  assert.equal(signature.alg, 'ed25519');
  assert.equal(signature.kid, pair.publicKey.kid);
  assert.equal(fromB64u(signature.value).length, 64);
  assert.deepEqual(Object.keys(signature).sort(), ['alg', 'kid', 'value']);
  c.verify(JSON.parse(JSON.stringify(signature)) as Signature, 'checkpoint 17', pair.publicKey);
  c.verify(signature, 'checkpoint 17', [c.generateSigningKeyPair('ed25519').publicKey, pair.publicKey]);
  assertCode(() => c.verify(signature, 'checkpoint 18', pair.publicKey), 'signature_invalid');
  assertCode(() => c.verify(flip(signature, 'value'), 'checkpoint 17', pair.publicKey), 'signature_invalid');
  assertCode(() => c.verify({ ...signature, value: signature.value.slice(0, 20) }, 'checkpoint 17', pair.publicKey), 'signature_invalid');
  const impostor = c.generateSigningKeyPair('ed25519', { kid: pair.publicKey.kid });
  assertCode(() => c.verify(signature, 'checkpoint 17', impostor.publicKey), 'signature_invalid');
  assertCode(() => c.verify(signature, 'checkpoint 17', c.generateSigningKeyPair('ed25519').publicKey), 'signature_invalid', 'unknown kid');
  assertCode(() => c.verify(signature, 'checkpoint 17', []), 'signature_invalid', 'no keys');
});

test('signature: wrong, unknown and disallowed algorithms are refused', () => {
  const pair = c.generateSigningKeyPair('ed25519');
  const signature = c.sign(pair.privateKey, 'm');
  const relabelled = postQuantumExpected(c, 'ml-dsa-65') ? 'algorithm_mismatch' : 'algorithm_unsupported';
  assertCode(() => c.verify({ ...signature, alg: 'ml-dsa-65' }, 'm', pair.publicKey), relabelled);
  assertCode(() => c.verify({ ...signature, alg: 'none' as SignatureAlgorithm }, 'm', pair.publicKey), 'algorithm_unsupported');
  assertCode(() => c.verify({ ...signature, alg: 'rsa-pkcs1' as SignatureAlgorithm }, 'm', pair.publicKey), 'algorithm_unsupported');
  assertCode(() => c.verify(signature, 'm', pair.publicKey, { allow: ['ml-dsa-65'] }), 'algorithm_not_allowed');
  assertCode(() => c.verify(signature, 'm', pair.publicKey, { allow: [] }), 'algorithm_not_allowed');
  c.verify(signature, 'm', pair.publicKey, { allow: ['ed25519'] });
  assertCode(() => c.generateSigningKeyPair('dsa' as SignatureAlgorithm), 'algorithm_unsupported');
  for (const bad of [null, {}, { alg: 'ed25519', value: 'AA' }, { alg: 'ed25519', kid: 'k', value: '**' }, { alg: 'ed25519', kid: 7, value: 'AA' }]) {
    assertCode(() => c.verify(bad as unknown as Signature, 'm', pair.publicKey), 'validation_failed', JSON.stringify(bad));
  }
  // A public key cannot sign, and a private key is not accepted as a verification key.
  assert.throws(() => c.sign(pair.publicKey as never, 'm'));
  assert.throws(() => c.verify(signature, 'm', pair.privateKey as never));
});

test('signature: keys round-trip through their stored form; a mislabelled key is refused', () => {
  const pair = c.generateSigningKeyPair('ed25519', { kid: 'ledger-2026' });
  const stored = c.exportPublicKey(pair.publicKey);
  assert.deepEqual(Object.keys(stored).sort(), ['alg', 'kid', 'spki']);
  assert.equal(stored.kid, 'ledger-2026');
  const publicKey = c.importPublicKey(JSON.parse(JSON.stringify(stored)) as typeof stored);
  const privateKey = c.importPrivateKey(c.exportPrivateKey(pair.privateKey));
  c.verify(c.sign(privateKey, 'm'), 'm', publicKey);
  assertCode(() => c.importPublicKey({ ...stored, alg: 'ml-dsa-65' }), postQuantumExpected(c, 'ml-dsa-65') ? 'algorithm_mismatch' : 'algorithm_unsupported');
  assertCode(() => c.importPublicKey({ ...stored, alg: 'rsa' as SignatureAlgorithm }), 'algorithm_unsupported');
  assertCode(() => c.importPublicKey({ ...stored, spki: 'AAAA' }), 'validation_failed');
  assertCode(() => c.importPrivateKey({ alg: 'ed25519', kid: 'k', pkcs8: stored.spki }), 'validation_failed');
  // Without a caller-chosen id, the id is derived from the public key, so both halves agree.
  const derived = c.generateSigningKeyPair('ed25519');
  assert.equal(derived.privateKey.kid, derived.publicKey.kid);
  assert.equal(c.importPublicKey({ alg: 'ed25519', spki: c.exportPublicKey(derived.publicKey).spki }).kid, derived.publicKey.kid);
  assert.deepEqual(JSON.parse(JSON.stringify(pair.privateKey)), { alg: 'ed25519', kid: 'ledger-2026' });
});

test('signature: ML-DSA-65 when the runtime has it, otherwise a recorded notice and a closed door', () => {
  const entry = c.capabilities().algorithms.find((item) => item.id === 'ml-dsa-65');
  assert.ok(entry, 'the report lists ml-dsa-65 either way');
  if (!postQuantumExpected(c, 'ml-dsa-65')) {
    assert.equal(entry.available, false);
    assert.ok(entry.notice && c.capabilities().notices.includes(entry.notice));
    assertCode(() => c.generateSigningKeyPair('ml-dsa-65'), 'algorithm_unsupported');
    return;
  }
  assert.equal(entry.available, true);
  const pair = c.generateSigningKeyPair('ml-dsa-65');
  const signature = c.sign(pair.privateKey, 'checkpoint 17');
  assert.equal(signature.alg, 'ml-dsa-65');
  assert.equal(signature.kid, pair.publicKey.kid);
  assert.equal(fromB64u(signature.value).length, 3309);
  c.verify(signature, 'checkpoint 17', pair.publicKey, { allow: ['ml-dsa-65'] });
  const reloaded = c.importPublicKey(c.exportPublicKey(pair.publicKey));
  c.verify(signature, 'checkpoint 17', reloaded);
  const reloadedPrivate = c.importPrivateKey(c.exportPrivateKey(pair.privateKey));
  assert.equal(reloadedPrivate.kid, pair.publicKey.kid);
  c.verify(c.sign(reloadedPrivate, 'checkpoint 18'), 'checkpoint 18', pair.publicKey);
  assertCode(() => c.verify(signature, 'checkpoint 18', pair.publicKey), 'signature_invalid');
  assertCode(() => c.verify(flip(signature, 'value'), 'checkpoint 17', pair.publicKey), 'signature_invalid');
  assertCode(() => c.verify({ ...signature, alg: 'ed25519' }, 'checkpoint 17', pair.publicKey), 'algorithm_mismatch');
  assertCode(() => c.verify(signature, 'checkpoint 17', pair.publicKey, { allow: ['ed25519'] }), 'algorithm_not_allowed');
});

test('a runtime without the post-quantum algorithms reports it and fails closed', () => {
  const classical = createCryptoRegistry({ disabled: ['ml-dsa-65', 'ml-kem-768'] });
  const report = classical.capabilities();
  for (const id of ['ml-dsa-65', 'ml-kem-768'] as const) {
    const entry = report.algorithms.find((item) => item.id === id);
    assert.equal(entry?.available, false);
    assert.ok(entry?.notice && report.notices.includes(entry.notice), id);
    assert.equal(classical.isAvailable(id), false);
  }
  assert.equal(report.notices.length, 2);
  assert.equal(report.postQuantum.signature, false);
  assert.equal(report.postQuantum.kem, false);
  assertCode(() => classical.generateSigningKeyPair('ml-dsa-65'), 'algorithm_unsupported');
  assertCode(() => classical.generateKemKeyPair('ml-kem-768'), 'algorithm_unsupported');
  const ed = classical.generateSigningKeyPair('ed25519');
  classical.verify(classical.sign(ed.privateKey, 'm'), 'm', ed.publicKey);
  if (postQuantumExpected(c, 'ml-dsa-65')) {
    const pq = c.generateSigningKeyPair('ml-dsa-65');
    const signature = c.sign(pq.privateKey, 'm');
    assertCode(() => classical.verify(signature, 'm', pq.publicKey), 'algorithm_unsupported');
    assertCode(() => classical.sign(pq.privateKey, 'm'), 'algorithm_unsupported');
    assertCode(() => classical.importPublicKey(c.exportPublicKey(pq.publicKey)), 'algorithm_unsupported');
  }
  if (postQuantumExpected(c, 'ml-kem-768')) {
    const kem = c.generateKemKeyPair('ml-kem-768');
    assertCode(() => classical.encapsulate(kem.publicKey), 'algorithm_unsupported');
    assertCode(() => classical.decapsulate(kem.privateKey, c.encapsulate(kem.publicKey).encapsulation), 'algorithm_unsupported');
  }
});

test('composite: a single-algorithm composite signs, verifies and rejects tampering', () => {
  const ed = c.generateSigningKeyPair('ed25519');
  const signature = c.signComposite([ed.privateKey], 'checkpoint');
  assert.equal(signature.alg, 'composite-v1');
  assert.deepEqual(signature.signatures.map((part) => part.alg), ['ed25519']);
  assert.deepEqual(c.verifyComposite(signature, 'checkpoint', [ed.publicKey], { require: ['ed25519'] }), {
    verified: ['ed25519'],
    unverified: [],
  });
  assertCode(() => c.verifyComposite(signature, 'checkpoint!', [ed.publicKey], { require: ['ed25519'] }), 'signature_invalid');
  // A component is bound to the composite: it is not a plain signature over the message, nor the reverse.
  assertCode(() => c.verify(signature.signatures[0] as Signature, 'checkpoint', ed.publicKey), 'signature_invalid');
  const plain: CompositeSignature = { alg: 'composite-v1', signatures: [c.sign(ed.privateKey, 'checkpoint')] };
  assertCode(() => c.verifyComposite(plain, 'checkpoint', [ed.publicKey], { require: ['ed25519'] }), 'signature_invalid');
  // The message a component really covers is in reserved space: plain signing and verifying refuse it,
  // so nobody can be led to sign plain text that then passes as a composite part, nor to accept a part as plain.
  const covered = 'ameen.composite-v1\ned25519\ncheckpoint';
  assertCode(() => c.sign(ed.privateKey, covered), 'validation_failed', 'plain sign of reserved text');
  assertCode(() => c.verify(signature.signatures[0] as Signature, covered, ed.publicKey), 'validation_failed', 'plain verify of reserved text');
  assertCode(() => c.sign(ed.privateKey, 'ameen.composite-v2\nanything'), 'validation_failed', 'future formats are reserved too');
  c.verify(c.sign(ed.privateKey, 'ameen composite'), 'ameen composite', ed.publicKey);
  // A required algorithm that is absent from the composite: invalid where the runtime could have checked it, unsupported where it could not.
  const missing = postQuantumExpected(c, 'ml-dsa-65') ? 'signature_invalid' : 'algorithm_unsupported';
  assertCode(() => c.verifyComposite(signature, 'checkpoint', [ed.publicKey], { require: ['ml-dsa-65'] }), missing, 'required missing');
  const noPq = createCryptoRegistry({ disabled: ['ml-dsa-65'] });
  assertCode(() => noPq.verifyComposite(signature, 'checkpoint', [ed.publicKey], { require: ['ml-dsa-65'] }), 'algorithm_unsupported', 'required missing, no ML-DSA');
  const edB = c.generateSigningKeyPair('ed25519');
  const other = c.signComposite([edB.privateKey], 'checkpoint');
  assertCode(() => c.verifyComposite(other, 'checkpoint', [ed.publicKey], { require: ['ed25519'] }), 'signature_invalid', 'key missing');
  assertCode(() => c.verifyComposite(signature, 'checkpoint', [ed.publicKey], { require: [] }), 'validation_failed');
  assertCode(() => c.signComposite([], 'checkpoint'), 'validation_failed');
  assertCode(() => c.signComposite([ed.privateKey, c.generateSigningKeyPair('ed25519').privateKey], 'checkpoint'), 'validation_failed');
  assertCode(() => c.verifyComposite({ ...signature, alg: 'composite-v0' as 'composite-v1' }, 'checkpoint', [ed.publicKey], { require: ['ed25519'] }), 'algorithm_unsupported');
  const padded = { ...signature, signatures: [...signature.signatures, { alg: 'x,y', kid: 'k', value: 'AA' }] } as unknown as CompositeSignature;
  assertCode(() => c.verifyComposite(padded, 'checkpoint', [ed.publicKey], { require: ['ed25519'] }), 'validation_failed');
  const doubled = { ...signature, signatures: [...signature.signatures, ...signature.signatures] };
  assertCode(() => c.verifyComposite(doubled, 'checkpoint', [ed.publicKey], { require: ['ed25519'] }), 'validation_failed');
});

test('composite: dual Ed25519 + ML-DSA-65 needs every required component', () => {
  if (!postQuantumExpected(c, 'ml-dsa-65')) {
    const ed = c.generateSigningKeyPair('ed25519');
    const single = c.signComposite([ed.privateKey], 'm');
    assertCode(() => c.verifyComposite(single, 'm', [ed.publicKey], { require: ['ed25519', 'ml-dsa-65'] }), 'algorithm_unsupported');
    return;
  }
  const ed = c.generateSigningKeyPair('ed25519');
  const pq = c.generateSigningKeyPair('ml-dsa-65');
  const keys = [ed.publicKey, pq.publicKey];
  const both: SignatureAlgorithm[] = ['ed25519', 'ml-dsa-65'];
  const signature = c.signComposite([pq.privateKey, ed.privateKey], 'checkpoint 17');
  assert.deepEqual(signature.signatures.map((part) => part.alg), both);
  const revived = JSON.parse(JSON.stringify(signature)) as CompositeSignature;
  assert.deepEqual(c.verifyComposite(revived, 'checkpoint 17', keys, { require: both }), { verified: both, unverified: [] });
  assert.deepEqual(c.verifyComposite(signature, 'checkpoint 17', keys, { require: ['ed25519'] }).verified, both);

  const [edPart, pqPart] = signature.signatures as [Signature, Signature];
  const cases: [string, CompositeSignature][] = [
    ['classical part tampered', { ...signature, signatures: [flip(edPart, 'value'), pqPart] }],
    ['post-quantum part tampered', { ...signature, signatures: [edPart, flip(pqPart, 'value')] }],
    ['post-quantum part stripped', { ...signature, signatures: [edPart] }],
    ['classical part stripped', { ...signature, signatures: [pqPart] }],
  ];
  for (const [label, forged] of cases) {
    assertCode(() => c.verifyComposite(forged, 'checkpoint 17', keys, { require: both }), 'signature_invalid', label);
    // Stripping is a downgrade: it fails even for a verifier that would have accepted one algorithm alone.
    assertCode(() => c.verifyComposite(forged, 'checkpoint 17', keys, { require: ['ed25519'] }), 'signature_invalid', `${label}, lenient`);
  }
  assertCode(() => c.verifyComposite(signature, 'checkpoint 17', [ed.publicKey], { require: both }), 'signature_invalid', 'key missing');
  assertCode(() => c.verifyComposite(signature, 'checkpoint 17', keys, { require: both, allow: ['ed25519'] }), 'algorithm_not_allowed');

  // A verifier whose runtime lacks ML-DSA: fails closed when it is required, reports it unverified when it is not.
  const classical = createCryptoRegistry({ disabled: ['ml-dsa-65'] });
  assertCode(() => classical.verifyComposite(signature, 'checkpoint 17', keys, { require: both }), 'algorithm_unsupported');
  assert.deepEqual(classical.verifyComposite(signature, 'checkpoint 17', keys, { require: ['ed25519'] }), {
    verified: ['ed25519'],
    unverified: ['ml-dsa-65'],
  });
  assertCode(() => classical.signComposite([ed.privateKey, pq.privateKey], 'm'), 'algorithm_unsupported');
});
