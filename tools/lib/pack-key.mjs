/** Files with keys that sign packs. What is in a private one is never said, and neither is a message that could quote it. */
import { readFileSync } from 'node:fs';
import { cryptoRegistry } from '@ameen/kernel';

export const PACK_ALGORITHMS = /** @type {const} */ (['ed25519', 'ml-dsa-65']);

/** @param {unknown} key */
const isRecord = (key) => typeof key === 'object' && key !== null && 'alg' in key && 'kid' in key && 'pkcs8' in key
  && PACK_ALGORITHMS.some((alg) => alg === key.alg) && typeof key.kid === 'string' && typeof key.pkcs8 === 'string';

/**
 * The private keys of a file, and the algorithms among them that this runtime does not have.
 * @param {string} path
 * @returns {{ keys: import('@ameen/kernel').SigningKey[], missing: string[] }}
 */
export function readPackKeys(path) {
  const text = readFileSync(path, 'utf8');
  try {
    const { keys } = JSON.parse(text);
    if (!Array.isArray(keys) || keys.length === 0 || !keys.every(isRecord)) throw new Error('not a list of keys');
    const [here, missing] = [keys.filter(({ alg }) => cryptoRegistry.isAvailable(alg)), keys.filter(({ alg }) => !cryptoRegistry.isAvailable(alg))];
    return { keys: here.map((key) => cryptoRegistry.importPrivateKey(key)), missing: missing.map(({ alg }) => alg) };
  } catch {
    throw new Error(`${path} holds no keys: it must be the private file that tools/make-pack-key.mjs writes`);
  }
}

/**
 * The public halves of a release, one for each algorithm, out of the file that tools/make-pack-key.mjs writes.
 * @param {string} path
 * @returns {import('@ameen/kernel').PublicKeyRecord[]}
 */
export function readPublicKeys(path) {
  const { keys } = JSON.parse(readFileSync(path, 'utf8'));
  const algorithms = Array.isArray(keys) ? keys.map(({ alg }) => alg).sort() : [];
  if (algorithms.join() !== [...PACK_ALGORITHMS].sort().join() || keys.some((/** @type {object} */ key) => 'pkcs8' in key)) throw new Error(`${path} does not hold the public halves of one key: ${PACK_ALGORITHMS.join(' and ')}`);
  return keys;
}

/**
 * What a key is called by what it is, and not by its name: 16 hexadecimal digits, from its public halves alone.
 * @param {readonly import('@ameen/kernel').PublicKeyRecord[]} records
 */
export const packKeyId = (records) => Buffer.from(cryptoRegistry.hash('sha-256', records.map(({ alg, spki }) => `${alg} ${spki}`).sort().join('\n')).value, 'base64url').toString('hex').slice(0, 16);

/** @param {readonly import('@ameen/kernel').SigningKey[]} keys */
export const publicHalves = (keys) => keys.map((key) => cryptoRegistry.exportPublicKey(cryptoRegistry.publicKeyOf(key)));
