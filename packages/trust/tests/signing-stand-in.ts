/** What stands in for a signing service outside the platform in the tests of trust. */
import { ErrorCodes, PlatformError, createLocalSigningService, type ErrorCode, type Signature, type SigningKeyRecord, type SigningServicePort } from '@ameen/kernel';
import { signingKeys } from './helpers.js';

export type Fault = 'none' | 'slow' | 'away' | 'refuses' | 'forbids' | 'other_message' | 'other_key' | 'listed_other_key' | 'part_dropped' | 'not_a_signature' | 'no_keys' | 'bad_keys' | 'same_id_twice';

/** What stands in for a signing service outside the platform: it holds the keys, counts what it is asked, and fails as it is told to. */
export function standIn(kid = 'svc-1') {
  // The service holds a second set of keys, which it lists and vouches for as well: the first listed signs.
  const second = signingKeys(`${kid}-b`);
  const inner = createLocalSigningService([...signingKeys(kid), ...second].map((key) => ({ key })));
  const stranger = createLocalSigningService(signingKeys(kid).map((key) => ({ key })));
  const state: { fault: Fault; signed: number; asked: number; refusal: ErrorCode } = { fault: 'none', signed: 0, asked: 0, refusal: ErrorCodes.FORBIDDEN };
  const never = new Promise<never>(() => undefined);
  /** The service as it is after it began to use a new key at once: the keys of before are among the earlier ones. */
  let renewed: SigningServicePort | undefined;
  const now = (): SigningServicePort => renewed ?? inner;
  const service: SigningServicePort = {
    async keys() {
      state.asked += 1;
      if (state.fault === 'slow') return never;
      if (state.fault === 'away' || state.fault === 'no_keys') throw new Error('connect ECONNREFUSED');
      if (state.fault === 'bad_keys') return { signing: [{ alg: 'ed25519', kid, spki: 'AAAA' }], earlier: [] };
      if (state.fault === 'forbids') throw new PlatformError(state.refusal, 'the service says no');
      const listed = await now().keys();
      // One key listed a second time, among the earlier ones: which of the two a signature names could not be told.
      if (state.fault === 'same_id_twice') return { signing: listed.signing, earlier: [listed.signing[0] as SigningKeyRecord] };
      return listed;
    },
    async sign(keys, message) {
      state.signed += 1;
      const { fault } = state;
      if (fault === 'slow') return never;
      if (fault === 'away') throw new Error('connect ECONNREFUSED');
      if (fault === 'refuses') throw new TypeError('500 from the service');
      if (fault === 'forbids') throw new PlatformError(state.refusal, 'the service says no');
      // A valid signature of the message, by keys the service lists and vouches for, which are not the ones it was asked for.
      if (fault === 'listed_other_key') return inner.sign(keys.map(({ alg }) => ({ alg, kid: `${kid}-b` })), message);
      if (fault === 'other_message') return inner.sign(keys, `${message} `);
      if (fault === 'other_key') return stranger.sign(keys, message);
      if (fault === 'part_dropped') return inner.sign(keys.slice(0, 1), message);
      if (fault === 'not_a_signature') return { alg: 'ed25519', kid, value: 'AAAA' } as Signature;
      return now().sign(keys, message);
    },
  };
  const renew = async (next: string): Promise<void> => {
    const before = await now().keys();
    renewed = createLocalSigningService(signingKeys(next).map((key) => ({ key })), { earlier: [...before.signing, ...before.earlier] });
  };
  return { service, state, renew };
}

