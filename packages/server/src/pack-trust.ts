/** Whose signature on a pack this deployment accepts, and which ones it asks for. */
import { cryptoRegistry, type CryptoRegistry, type PlatformConfig, type PublicKeyRecord, type SignatureAlgorithm } from '@ameen/kernel';
import { DEVELOPMENT_KEYS, type TrustPolicy } from '@ameen/packs';

/**
 * Production trusts the operator's keys alone, and every algorithm among them must have signed the
 * pack: whoever breaks one of them must not get by with the other one left out. What this runtime
 * does not have cannot be asked for; the loader says so in its notices, which go on record.
 * Elsewhere the development key is trusted as well.
 */
export function packTrust(environment: PlatformConfig['environment'], own: readonly PublicKeyRecord[], crypto: CryptoRegistry = cryptoRegistry): TrustPolicy {
  if (environment !== 'production') {
    const keys = [...own, ...DEVELOPMENT_KEYS].filter((key, index, all) => crypto.isAvailable(key.alg) && all.findIndex((other) => other.kid === key.kid && other.alg === key.alg) === index);
    return { keys, developmentKeys: 'accept' };
  }
  const named = [...new Set(own.map(({ alg }) => alg))].filter((alg) => crypto.isAvailable(alg)) as SignatureAlgorithm[];
  return { keys: own, developmentKeys: 'refuse', ...(named.length > 0 ? { require: named } : {}) };
}
