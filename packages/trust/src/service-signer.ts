/**
 * A signer whose keys are in a signing service, behind the kernel's `SigningServicePort`: the
 * service in this process for the defaults, or one outside. The service is not believed: its
 * answer is checked under the public keys before anything is stored with it, it is waited for only
 * so long, and whatever goes wrong signs nothing. What it signs names the time it was signed at,
 * and that time is signed with it: the key is held against it. See decision 0118.
 */
import {
  COMPOSITE_SIGNATURE,
  ErrorCodes,
  PlatformError,
  SIGNATURE_ALGORITHMS,
  cryptoRegistry,
  systemClock,
  type Clock,
  type CompositeSignature,
  type CryptoRegistry,
  type SignatureAlgorithm,
  type SigningKeyRecord,
  type VerifyKey,
  type SigningServicePort,
} from '@ameen/kernel';
import type { LedgerSignature } from './format.js';
import { spanOf, timedMessage, validAt } from './key-validity.js';
import { SigningKeysOfService, type KeyName, type Loaded } from './signing-keys.js';
import type { LedgerSigner } from './signer.js';

export interface ServiceSignerOptions {
  readonly clock?: Clock;
  readonly crypto?: CryptoRegistry;
  /** How long the service is waited for, for its keys and for a signature. Default 10 seconds, as for the key service. */
  readonly timeoutMs?: number;
  /** How long the list of keys is used before the service is asked again. Default 30 seconds. */
  readonly keepMs?: number;
  /** Told once for each thing that makes signatures weaker than they could be, such as a runtime without ML-DSA-65. */
  readonly onNotice?: (code: SignerNotice, detail: string) => void;
}

export type SignerNotice = 'classical_only.runtime' | 'classical_only.no_key';

const POST_QUANTUM = 'ml-dsa-65';

/** The key of an algorithm that signs at a moment: of those valid then, the one whose validity began last; of several with the same beginning, the first listed. */
function signingAt(signing: readonly SigningKeyRecord[], alg: SignatureAlgorithm, moment: number): SigningKeyRecord | undefined {
  let chosen: SigningKeyRecord | undefined;
  for (const record of signing) {
    if (record.alg !== alg || !validAt(record, moment)) continue;
    if (!chosen || (spanOf(record)?.from ?? Number.NEGATIVE_INFINITY) > (spanOf(chosen)?.from ?? Number.NEGATIVE_INFINITY)) chosen = record;
  }
  return chosen;
}

/** Throws unless the service answered with a valid signature of exactly the keys it was asked for. */
function checkAnswer(crypto: CryptoRegistry, answer: LedgerSignature, asked: readonly SigningKeyRecord[], message: string, verify: readonly VerifyKey[]): void {
  const parts = (answer as { alg?: unknown } | null)?.alg === COMPOSITE_SIGNATURE ? (answer as CompositeSignature).signatures : [answer as { alg?: unknown; kid?: unknown }];
  const same = Array.isArray(parts) && parts.length === asked.length && asked.every(({ alg, kid }) => parts.some((part) => part?.alg === alg && part.kid === kid));
  if (!same || (asked.length > 1) !== ((answer as { alg?: unknown }).alg === COMPOSITE_SIGNATURE)) throw new PlatformError(ErrorCodes.SIGNATURE_INVALID, 'not signed with the keys that were asked for');
  const allow = SIGNATURE_ALGORITHMS;
  if (asked.length > 1) crypto.verifyComposite(answer as CompositeSignature, message, verify, { require: asked.map(({ alg }) => alg), allow });
  else crypto.verify(answer as Exclude<LedgerSignature, CompositeSignature>, message, verify, { allow });
}

export function createServiceSigner(service: SigningServicePort, options: ServiceSignerOptions = {}): LedgerSigner {
  const { clock = systemClock, crypto = cryptoRegistry, timeoutMs = 10_000, keepMs = 30_000, onNotice } = options;
  const keys = new SigningKeysOfService(service, { clock, crypto, timeoutMs, keepMs });
  const noticed = new Set<string>();
  const notice = (code: SignerNotice, detail: string): void => {
    if (noticed.has(code)) return;
    noticed.add(code);
    onNotice?.(code, detail);
  };
  /** The keys that sign at a moment: Ed25519 always, and ML-DSA-65 with it where there is such a key and this runtime can check it. */
  const choose = ({ keys: { signing } }: Loaded, moment: number, at: string): SigningKeyRecord[] => {
    const classical = signingAt(signing, 'ed25519', moment);
    if (!classical) throw new PlatformError(ErrorCodes.CREDENTIAL_MISSING, `signer: no Ed25519 signing key is valid at ${at}; nothing is signed`);
    if (!crypto.isAvailable(POST_QUANTUM)) {
      notice('classical_only.runtime', 'this runtime has no ML-DSA-65: signatures are made with Ed25519 alone, and an ML-DSA-65 part of a signature is not checked here');
      return [classical];
    }
    const second = signingAt(signing, POST_QUANTUM, moment);
    if (!second) notice('classical_only.no_key', 'no ML-DSA-65 signing key is valid now: signatures are made with Ed25519 alone');
    return second ? [classical, second] : [classical];
  };
  return Object.freeze({
    async sign(message: string): Promise<LedgerSignature> {
      const current = await keys.load();
      // The time of signing is this node's own, read once: the keys are chosen by it, and it is signed together with the message.
      const moment = clock.now();
      const signedAt = new Date(moment).toISOString();
      const asked = choose(current, moment, signedAt);
      const signed = timedMessage(signedAt, message);
      const answer = await keys.ask('to sign', (outside) => outside.sign(asked.map(({ alg, kid }) => ({ alg, kid })), signed));
      try {
        checkAnswer(crypto, answer, asked, signed, current.verify);
      } catch (error) {
        throw new PlatformError(ErrorCodes.SIGNATURE_INVALID, `signer: the signing service answered with something that is no valid signature of the key ${asked.map(({ kid }) => kid).join(', ')}; nothing is signed with it`, { cause: error });
      }
      return { ...answer, signedAt };
    },
    publicKeys: async (named?: readonly KeyName[]) => (await (named === undefined ? keys.load() : keys.naming(named))).published,
  });
}
