/** Which signatures production asks of a pack: one for each algorithm the operator's trusted keys name, as far as this runtime has it. */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { createCryptoRegistry, cryptoRegistry } from '@ameen/kernel';
import { createPackLoader, readPackFiles, signPack, SIGNATURE_FILE } from '@ameen/packs';
import { packTrust } from '../src/pack-trust.js';

const hasPq = cryptoRegistry.isAvailable('ml-dsa-65');
const [classic, pq] = (['ed25519', 'ml-dsa-65'] as const).map((alg) => (alg === 'ed25519' || hasPq ? cryptoRegistry.generateSigningKeyPair(alg, { kid: `release-${alg}` }) : undefined));

test('production asks for both halves where the trusted keys name both; without ML-DSA it goes on with one, and a notice says so', { skip: hasPq ? false : 'this runtime has no ml-dsa-65' }, async () => {
  assert.ok(classic && pq);
  const own = [classic, pq].map(({ publicKey }) => cryptoRegistry.exportPublicKey(publicKey));
  const files = new Map(await readPackFiles(join(import.meta.dirname, '../../../packs/generic')));
  const { id, version } = JSON.parse(files.get('pack.json') ?? '') as { id: string; version: string };
  const signed = (...keys: Parameters<typeof signPack>[3][number][]) => new Map(files).set(SIGNATURE_FILE, JSON.stringify(signPack(cryptoRegistry, { id, version }, files, keys)));
  const [both, half] = [signed(classic.privateKey, pq.privateKey), signed(classic.privateKey)];

  const strict = createPackLoader({ trust: packTrust('production', own) });
  assert.deepEqual(strict.loadFiles(both, id).signature.algorithms, ['ed25519', 'ml-dsa-65']);
  assert.throws(() => strict.loadFiles(half, id), { code: 'signature_invalid' });
  assert.deepEqual(createPackLoader({ trust: packTrust('production', own.slice(0, 1)) }).loadFiles(half, id).signature.algorithms, ['ed25519'], 'who trusts a classical key alone is asked for no more');

  const older = createCryptoRegistry({ disabled: ['ml-dsa-65'] });
  const { algorithms, notices } = createPackLoader({ crypto: older, trust: packTrust('production', own, older) }).loadFiles(both, id).signature;
  assert.deepEqual(algorithms, ['ed25519']);
  assert.match(notices.join('\n'), /this runtime has no ml-dsa-65/);
});

test('the development key is trusted beside the operator\'s own, but never in production', () => {
  assert.ok(classic);
  const own = [cryptoRegistry.exportPublicKey(classic.publicKey)];
  assert.deepEqual([packTrust('production', own).keys, packTrust('production', own).developmentKeys], [own, 'refuse']);
  assert.ok(packTrust('development', own).keys.length > 1);
});
