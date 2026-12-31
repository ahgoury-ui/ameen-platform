/**
 * That the server heard a text itself. `listen` gives a tag over what it heard, in which session
 * and how surely, made with a key of the tenant that every server of the platform has; a text
 * counts as spoken only with it. Without it anybody could have the tenant's voice say words of
 * theirs back to them, or say of a yes that it was heard surely. Decision 0125.
 */
import { ErrorCodes, canonicalJson, isPlatformError, type CryptoRegistry, type Heard, type KeyValueStore, type TenantKeysPort, type TenantScope } from '@ameen/kernel';
import { HttpError } from '../http/reply.js';

/** From being heard to being sent as a message: a browser does it at once, with its tries. */
export const PROOF_MS = 2 * 60_000;
/** For so long the message it was used for can be sent again. */
const USED_MS = 24 * 3_600_000;
const NAMESPACE = 'server.rate';

export interface Spoken {
  readonly sessionId: string;
  readonly text: string;
  readonly certainty?: number;
}
export interface Proofs {
  make(scope: TenantScope, spoken: Spoken): Promise<string>;
  /** Refuses a message that names something the server did not hear, or not lately, or that was sent before as another message. `open`: asked only of a new one. */
  check(scope: TenantScope, said: Omit<Spoken, 'certainty'> & { readonly heard: Heard; readonly proof: string; readonly idempotencyKey: string }, open: () => Promise<boolean>): Promise<void>;
}
export interface ProofsDeps {
  readonly keys: Pick<TenantKeysPort, 'digest'>;
  readonly kv: Pick<KeyValueStore, 'get' | 'set'>;
  readonly crypto: Pick<CryptoRegistry, 'hash' | 'randomToken' | 'constantTimeEqual'>;
  readonly now: () => number;
}

export function createProofs({ keys, kv, crypto, now }: ProofsDeps): Proofs {
  const refused = (): HttpError => new HttpError(ErrorCodes.CONFLICT, 409, 'heard_not_proven');
  const digest = (text: string): string => crypto.hash('sha-256', text).value;
  const tagOf = async (scope: TenantScope, { sessionId, text, certainty }: Spoken, until: string, one: string): Promise<string> =>
    (await keys.digest(scope, 'heard', canonicalJson({ sessionId, text, certainty: certainty ?? null, until, one }))).replace(/^[^:]*:/, '');
  return {
    async make(scope, spoken) {
      const [until, one] = [String(now() + PROOF_MS), crypto.randomToken(16)];
      return `${until}.${one}.${await tagOf(scope, spoken, until, one)}`;
    },
    async check(scope, { sessionId, text, heard: { certainty }, proof, idempotencyKey }, open) {
      const [until = '', one = '', tag = ''] = proof.split('.');
      if (!crypto.constantTimeEqual(tag, await tagOf(scope, { sessionId, text, ...(certainty === undefined ? {} : { certainty }) }, until, one))) throw refused();
      const [name, message] = [`voice:heard:${digest(proof)}`, digest(idempotencyKey)];
      const usedFor = async (): Promise<unknown> => (await kv.get<string>(scope, NAMESPACE, name))?.value;
      // The same message again: it gets the answer it had, whatever became of the voice since.
      if ((await usedFor()) === message) return;
      if (!(now() <= Number(until)) || !(await open())) throw refused();
      try {
        // Only one message can write it, also of two at the same moment.
        await kv.set(scope, NAMESPACE, name, message, { ifVersion: 0, ttlMs: USED_MS });
      } catch (error) {
        if (!isPlatformError(error) || error.code !== ErrorCodes.CONFLICT) throw error;
        if ((await usedFor()) !== message) throw refused();
      }
    },
  };
}
