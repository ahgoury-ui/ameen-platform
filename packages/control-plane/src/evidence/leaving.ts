/**
 * A parcel that leaves for one tenant. Who takes it, and what, is on the tenant's record before its
 * first byte: most of what is in it has left long before its signed list, which comes last. How it
 * ended is on record too. One that was started and has no end was cut off with the server.
 */
import { ErrorCodes, PlatformError, isPlatformError, isoTimestamp, type JsonObject, type Principal, type TenantScope } from '@ameen/kernel';
import { sealParcel, type TarFile } from '@ameen/trust';
import { actorOf, type ControlPlaneDeps } from '../deps.js';

export type LeavingState = 'started' | 'created' | 'broken_off';

export interface Leaving {
  readonly scope: TenantScope;
  readonly by: Principal;
  readonly kind: string;
  /** The types of the entries in the ledger. */
  readonly entries: Readonly<Record<LeavingState, string>>;
  /** Its own, for each time it is made. */
  readonly id: string;
  /** What was asked for: the change, or the framework and the period. */
  readonly asked: JsonObject;
  /** What the parcel says about itself. Asked for when its last file was made. */
  readonly about: () => JsonObject;
  readonly files: () => AsyncIterable<TarFile>;
  /** After each entry in the ledger. */
  readonly keep?: (state: LeavingState, at: string, data: JsonObject) => Promise<void>;
}

/** Lists of what is in a parcel stay in the parcel, whose digest is in the ledger, so that a record stays a record. */
const brief = (about: JsonObject): JsonObject => Object.fromEntries(Object.entries(about).filter(([, value]) => typeof value !== 'object'));

export function createLeaving({ trust, signer, clock, crypto }: ControlPlaneDeps): (parcel: Leaving) => AsyncGenerator<Uint8Array> {
  const busy = new Set<string>();

  async function note({ scope, by, kind, entries, id, asked, keep }: Leaving, state: LeavingState, more: JsonObject = {}, recorded: () => void = () => undefined): Promise<void> {
    const at = isoTimestamp(clock);
    const data: JsonObject = { ...asked, ...more, id };
    await trust.ledger.append(scope, { type: entries[state], actor: actorOf(by), subject: `${kind}:${id}`, data, occurredAt: at });
    recorded();
    await keep?.(state, at, data);
  }

  /** Nothing has been sent yet: whoever asks gets a refusal, and no file. */
  async function begin(parcel: Leaving, recorded: () => void): Promise<void> {
    try {
      await note(parcel, 'started', {}, recorded);
    } catch (error) {
      throw isPlatformError(error) ? error : Object.assign(new PlatformError(ErrorCodes.UNAVAILABLE, 'control plane: it cannot be recorded that this file is made, so it is not made'), { cause: error });
    }
  }

  return async function* leave(parcel) {
    const { scope, kind, about, files } = parcel;
    if (busy.has(scope.tenantId)) throw new PlatformError(ErrorCodes.CONFLICT, 'control plane: another file of this tenant is being made; wait until it is done', { details: { reason: 'file_being_made' } });
    busy.add(scope.tenantId);
    let open = false;
    let reason = 'reader_gone';
    try {
      await begin(parcel, () => void (open = true));
      const madeAt = isoTimestamp(clock);
      yield* sealParcel(files(), {
        crypto, signer, head: () => ({ kind, tenantId: scope.tenantId, madeAt, about: about() }),
        record: (sealed) => note(parcel, 'created', { ...brief(about()), ...sealed }),
      });
      open = false;
    } catch (error) {
      reason = 'failed';
      throw error;
    } finally {
      // Where the ledger takes this no more, the entry that it was started stands alone.
      if (open) await note(parcel, 'broken_off', { reason }).catch(() => undefined);
      busy.delete(scope.tenantId);
    }
  };
}
