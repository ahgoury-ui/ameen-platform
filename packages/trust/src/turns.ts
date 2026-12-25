/**
 * Taking turns at one ledger. The store lets one of several appends win and the others link again.
 * Between two busy nodes that is not fair: the winner knows the end of the chain and is ready with
 * the next append before the loser has read it. So a writer that keeps losing announces itself
 * beside the ledger, and a writer that keeps winning looks for such an announcement now and then
 * and lets the other go first. The announcement orders the writers only. What keeps the chain whole
 * is still the store, which accepts one append per position whatever is announced.
 */
import { ErrorCodes, isPlatformError, type StoragePort, type TenantScope } from '@ameen/kernel';

/** The announcement of one waiting writer. A store that cannot keep one leaves it out. */
export interface TurnClaim {
  /** Announces this writer. `false` when another writer is announced already. */
  take(): Promise<boolean>;
  /** Whether a writer is announced. */
  waiting(): Promise<boolean>;
  release(): Promise<void>;
}

/** Lost appends after which a writer announces itself. */
export const CLAIM_AFTER = 2;
/** Attempts of a writer that is announced, or that waits for one that is: the others make way for it. */
export const CLAIMED_ATTEMPTS = 60;
/** Appends in a row after which a writer looks whether another one waits. */
export const LOOK_EVERY = 8;
/** How often a writer that makes way looks again before it goes on regardless. */
const MAX_LOOKS = 40;
/** An announcement of a process that has stopped ends by itself. */
const CLAIM_TTL_MS = 5000;

const KEY = 'ledger.turn';

export function tenantTurnClaim(storage: StoragePort, scope: TenantScope, namespace: string): TurnClaim {
  let version: number | undefined;
  return {
    async take() {
      try {
        version = await storage.kv.set(scope, namespace, KEY, true, { ifVersion: 0, ttlMs: CLAIM_TTL_MS });
        return true;
      } catch (error) {
        if (isPlatformError(error) && error.code === ErrorCodes.CONFLICT) return false;
        throw error;
      }
    },
    waiting: async () => (await storage.kv.get(scope, namespace, KEY)) !== undefined,
    async release() {
      if (version !== undefined) await storage.kv.delete(scope, namespace, KEY, { ifVersion: version });
      version = undefined;
    },
  };
}

/** One append's part in the taking of turns. No failure here fails the append: it only loses its place. */
export class Turn {
  readonly #claim: TurnClaim | undefined;
  readonly #pause: (attempt: number) => Promise<void>;
  #announced = false;
  #lost = 0;

  constructor(claim: TurnClaim | undefined, pause: (attempt: number) => Promise<void>) {
    this.#claim = claim;
    this.#pause = pause;
  }

  /** Lets an announced writer go first. Bounded, whatever is stored. */
  async makeWay(): Promise<void> {
    if (!this.#claim) return;
    for (let look = 1; look <= MAX_LOOKS; look += 1) {
      if (!(await this.#claim.waiting().catch(() => false))) return;
      await this.#pause(look);
    }
  }

  /** Told after each lost append. */
  async lost(): Promise<void> {
    this.#lost += 1;
    if (!this.#claim || this.#announced || this.#lost < CLAIM_AFTER) return;
    this.#announced = await this.#claim.take().catch(() => false);
  }

  /** How often this append may be tried. */
  attempts(usual: number): number {
    return this.#claim ? CLAIMED_ATTEMPTS : usual;
  }

  async over(): Promise<void> {
    if (this.#announced) await this.#claim?.release().catch(() => undefined);
    this.#announced = false;
  }
}
