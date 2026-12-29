/**
 * The mark an erasure leaves for as long as work that began before it could still write. A person
 * who is being erased is marked first and looked for afterwards; whoever writes about them asks for
 * the mark after the write (`ErasurePort` in the kernel). So of a write and an erasure at the same
 * moment, one always sees the other. The mark holds a digest of the person and goes by itself.
 */
import { ErrorCodes, PlatformError, personKey, type CryptoRegistry, type ErasurePort, type JsonObject, type StoragePort, type TenantScope } from '@ameen/kernel';

/** Key-value namespace: key of a person to the mark of their last erasure. */
export const ERASURES = 'trust.erasures';
/** Longer than any work goes on that began before the erasure: a session ends after a day, a turn long before. */
const KEPT_MS = 2 * 86_400_000;
/** An erasure whose process stopped holds nobody up for longer than this. */
const RUNNING_MS = 15 * 60_000;
/** The stamp of somebody who was not erased lately. */
const NEVER = 'none';

interface Mark extends JsonObject {
  /** Another for every erasure: a stamp from before it never fits again. */
  readonly id: string;
  /** Until when the erasure may be running; 0 once it has ended. */
  readonly runningUntil: number;
}

export interface Erasures extends ErasurePort {
  /** Runs an erasure of the person with nobody able to keep anything about them unnoticed. */
  during<T>(scope: TenantScope, subjectId: string, work: () => Promise<T>): Promise<T>;
}

export interface ErasuresDeps {
  readonly storage: Pick<StoragePort, 'kv'>;
  readonly crypto: CryptoRegistry;
  readonly now: () => number;
}

export function createErasures({ storage: { kv }, crypto, now }: ErasuresDeps): Erasures {
  const markOf = async (scope: TenantScope, subjectId: string): Promise<Mark | undefined> => (await kv.get<Mark>(scope, ERASURES, personKey(crypto, scope, subjectId)))?.value;
  const put = async (scope: TenantScope, subjectId: string, mark: Mark): Promise<void> => void (await kv.set(scope, ERASURES, personKey(crypto, scope, subjectId), mark, { ttlMs: KEPT_MS }));
  const refused = (): PlatformError => new PlatformError(ErrorCodes.CONFLICT, 'the data of this person is being erased, or was erased since this work began');
  return Object.freeze({
    async stamp(scope, subjectId) {
      const mark = await markOf(scope, subjectId);
      if (mark && now() < mark.runningUntil) throw refused();
      return mark?.id ?? NEVER;
    },
    async holds(scope, subjectId, stamp) {
      if (((await markOf(scope, subjectId))?.id ?? NEVER) !== stamp) throw refused();
    },
    async during(scope, subjectId, work) {
      const id = crypto.randomToken(16);
      await put(scope, subjectId, { id, runningUntil: now() + RUNNING_MS });
      try {
        return await work();
      } finally {
        // Also after a failure: the person is served again, and the next try of the request marks them anew. When it cannot be written, the time above ends it.
        // Of two at once, the mark is the later one's, and only that one ends it.
        if ((await markOf(scope, subjectId).catch(() => undefined))?.id === id) await put(scope, subjectId, { id, runningUntil: 0 }).catch(() => undefined);
      }
    },
  } satisfies Erasures);
}
