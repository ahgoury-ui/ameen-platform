import { cryptoRegistry, type CryptoRegistry, type SigningKey } from '../crypto/index.js';
import { ErrorCodes, PlatformError } from '../errors.js';
import type { SigningKeyRecord, SigningKeys, SigningServicePort } from '../ports/signing.js';

/** A signing key in this process, with the time it is valid for. */
export interface HeldSigningKey {
  readonly key: SigningKey;
  readonly notBefore?: string;
  readonly notAfter?: string;
}

/**
 * A signing service inside this process: the private keys are in its memory, which is as good as
 * the place they were read from. `held` is newest first; `earlier` are public keys of keys that
 * are no longer held.
 */
export function createLocalSigningService(held: readonly HeldSigningKey[], options: { readonly earlier?: readonly SigningKeyRecord[]; readonly crypto?: CryptoRegistry } = {}): SigningServicePort {
  const { earlier = [], crypto = cryptoRegistry } = options;
  if (!Array.isArray(held) || held.length === 0) throw new PlatformError(ErrorCodes.VALIDATION_FAILED, 'a signing service needs at least one signing key');
  const signing = (held as readonly HeldSigningKey[]).map(({ key, notBefore, notAfter }): SigningKeyRecord => ({
    ...crypto.exportPublicKey(crypto.publicKeyOf(key)),
    ...(notBefore === undefined ? {} : { notBefore }),
    ...(notAfter === undefined ? {} : { notAfter }),
  }));
  const names = [...signing, ...earlier].map(({ alg, kid }) => JSON.stringify([alg, kid]));
  if (new Set(names).size !== names.length) throw new PlatformError(ErrorCodes.VALIDATION_FAILED, 'two signing keys of one algorithm have the same id');
  const keys: SigningKeys = Object.freeze({ signing: Object.freeze(signing), earlier: Object.freeze([...earlier]) });
  const service: SigningServicePort = {
    keys: async () => keys,
    async sign(refs, message) {
      const chosen = refs.map(({ alg, kid }) => held.find(({ key }) => key.alg === alg && key.kid === kid)?.key);
      if (chosen.length === 0 || chosen.some((key) => key === undefined)) throw new PlatformError(ErrorCodes.CREDENTIAL_MISSING, 'signing service: a key that was asked for is not there');
      const [single] = chosen as readonly SigningKey[];
      return chosen.length === 1 && single ? crypto.sign(single, message) : crypto.signComposite(chosen as readonly SigningKey[], message);
    },
  };
  return Object.freeze(service);
}
