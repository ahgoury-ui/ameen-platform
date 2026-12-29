/** A parcel that leaves for one tenant: one at a time, and with its end only once it is on the tenant's record. */
import { ErrorCodes, PlatformError, isoTimestamp, type JsonObject, type Principal, type TenantScope } from '@ameen/kernel';
import { sealParcel, type TarFile } from '@ameen/trust';
import { actorOf, type ControlPlaneDeps } from '../deps.js';

export interface Leaving {
  readonly scope: TenantScope;
  readonly by: Principal;
  /** What the parcel is, and the type of the record that it was made. */
  readonly kind: string;
  readonly type: string;
  readonly id: string;
  /** What the parcel says about itself. Asked for when its last file was made. */
  readonly about: () => JsonObject;
  readonly files: () => AsyncIterable<TarFile>;
  /** After the record, before the end is given out. */
  readonly then?: (made: { readonly madeAt: string; readonly data: JsonObject }) => Promise<void>;
}

/** What the lists in a parcel say about its whole content goes into the ledger by its digest alone, so that a record stays a record. */
const brief = (about: JsonObject): JsonObject => Object.fromEntries(Object.entries(about).filter(([, value]) => typeof value !== 'object'));

export function createLeaving({ trust, signer, clock, crypto }: ControlPlaneDeps): (parcel: Leaving) => AsyncGenerator<Uint8Array> {
  const busy = new Set<string>();
  return async function* leave({ scope, by, kind, type, id, about, files, then }) {
    if (busy.has(scope.tenantId)) throw new PlatformError(ErrorCodes.CONFLICT, 'control plane: another file of this tenant is being made; wait until it is done');
    busy.add(scope.tenantId);
    try {
      const madeAt = isoTimestamp(clock);
      yield* sealParcel(files(), {
        crypto, signer, head: () => ({ kind, tenantId: scope.tenantId, madeAt, about: about() }),
        async record(sealed) {
          const data: JsonObject = { ...brief(about()), ...sealed };
          await trust.ledger.append(scope, { type, actor: actorOf(by), subject: `${kind}:${id}`, data, occurredAt: isoTimestamp(clock) });
          await then?.({ madeAt, data });
        },
      });
    } finally {
      busy.delete(scope.tenantId);
    }
  };
}
