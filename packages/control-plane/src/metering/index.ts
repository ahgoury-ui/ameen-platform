/** The count of each tenant, its limits and its notices. The composition root makes it before the runtime, which asks it. */
import { ErrorCodes, PlatformError, type Clock, type StoragePort, type TenantScope } from '@ameen/kernel';
import type { ModelGateway } from '@ameen/model-gateway';
import type { AuditLedger } from '@ameen/trust';
import { createLimiter, createNotices, planNow, type Limiter } from './limiter.js';
import { createMeter, type Meter } from './meter.js';
import { createTime, type MeteringTime } from './time.js';
import type { Feature } from './plans.js';

export interface Metering {
  readonly meter: Meter;
  readonly limiter: Limiter;
  /** By which time a month is over. */
  readonly time: MeteringTime;
  /** Counts what came, closes what is over and gives the notices that are due. Within the tenant's own context; `overBy` is what `time` says, asked before that. */
  tend(scope: TenantScope, overBy: number): Promise<void>;
  /** Refuses to switch something on that the plan of the tenant does not have. Without a plan everything is open; when nobody can say which plan it is, the answer is no. */
  mayHave(scope: TenantScope, feature: Feature): Promise<void>;
}

export interface MeteringDeps {
  readonly storage: Pick<StoragePort, 'documents'>;
  readonly ledger: Pick<AuditLedger, 'read' | 'append' | 'appendOnce' | 'appendPlatform'>;
  readonly usage: ModelGateway['usage'];
  readonly clock: Clock;
  /** Where the platform keeps what is its own. */
  readonly home: () => TenantScope;
  /** The clock of this server is far ahead of the time that is known: no month is closed on it. */
  readonly onDoubt: (error: Error) => void;
  /** The count could not be read while somebody waited: the turn went on. */
  readonly onTrouble: (scope: TenantScope, error: unknown) => void;
}

export function createMetering(deps: MeteringDeps): Metering {
  const { clock } = deps;
  const time = createTime(deps);
  const meter = createMeter(deps);
  const notices = createNotices(deps);
  return Object.freeze({
    meter,
    time,
    limiter: createLimiter({ meter, notices, clock, onTrouble: deps.onTrouble }),
    async tend(scope: TenantScope, overBy: number) {
      await meter.close(scope, { overBy });
      const { state, complete } = await meter.refresh(scope, 100);
      if (complete) await notices.give(scope, state);
    },
    async mayHave(scope: TenantScope, feature: Feature) {
      const { state, complete } = await meter.refresh(scope);
      if (!complete) throw new PlatformError(ErrorCodes.UNAVAILABLE, 'control plane: the plan of this tenant is not known at the moment');
      const { plan } = planNow(state, clock.now());
      if (plan && !plan.features.includes(feature)) throw new PlatformError(ErrorCodes.CONFLICT, `control plane: the plan of this tenant has no ${feature}`, { details: { feature } });
    },
  } satisfies Metering);
}
