/**
 * Everything of a tenant in one signed file, for a customer who leaves. There are all its
 * customers' data in it, so two people decide on it, and the one who asked has a day to take it.
 * See docs/decisions/0116-the-archive-of-a-tenant.md.
 */
import { ErrorCodes, PlatformError, createIdGenerator, type JsonObject, type Principal, type TenantScope } from '@ameen/kernel';
import type { ChangeKind, ChangeRequest } from '@ameen/policy';
import type { Bundles } from '../bundle/import.js';
import type { ControlPlaneDeps } from '../deps.js';
import type { Leaving } from '../evidence/leaving.js';
import { invalid } from '../input.js';
import { only } from '../kinds.js';
import { contentOf, type Tally } from './content.js';

export const ARCHIVE_KIND = 'tenant.archive';
/** How long after it was agreed to and carried out the file can be fetched, as often as it takes. */
export const FETCH_MS = 24 * 60 * 60_000;
const ENTRIES = { started: 'tenant.archive.started', created: 'tenant.archive.created', broken_off: 'tenant.archive.broken_off' } as const;
export const EVERYTHING: JsonObject = Object.freeze({ holds: 'everything' });

/** Agreeing changes nothing by itself: what it permits is read from the request. */
export const archiveKind: ChangeKind = {
  kind: ARCHIVE_KIND, proposePermission: 'tenant.manage', approvePermission: 'privacy.manage', breakGlass: false,
  subjectOf(payload) {
    only(payload, 'holds');
    if (payload['holds'] !== EVERYTHING['holds']) throw invalid('this is not a change of this kind');
    return 'tenant:archive';
  },
  apply: async () => undefined,
};

/** Until when somebody can fetch the archive of a change. Undefined for whoever did not ask for it, and when it is not there or not there any more. */
export function fetchUntil({ kind, status, maker, appliedAt }: ChangeRequest, by: Principal, now: number): string | undefined {
  if (kind !== ARCHIVE_KIND || status !== 'applied' || appliedAt === undefined || maker.id !== by.id) return undefined;
  const until = Date.parse(appliedAt) + FETCH_MS;
  return now > until ? undefined : new Date(until).toISOString();
}

export interface Archives {
  make(scope: TenantScope, by: Principal, change: string): Promise<{ readonly name: string; readonly body: AsyncIterable<Uint8Array> }>;
}

export function createArchives(deps: ControlPlaneDeps, bundles: Bundles, leave: (parcel: Leaving) => AsyncGenerator<Uint8Array>): Archives {
  const { policy: { approvals }, clock } = deps;
  const ids = createIdGenerator({ clock });
  return Object.freeze({
    async make(scope, by, id) {
      const change = await approvals.get(scope, id);
      if (!change || change.kind !== ARCHIVE_KIND) throw new PlatformError(ErrorCodes.NOT_FOUND, 'control plane: there is no such request');
      if (change.status !== 'applied' || change.appliedAt === undefined) throw new PlatformError(ErrorCodes.CONFLICT, 'control plane: this archive was not agreed to, or not carried out yet');
      if (change.maker.id !== by.id) throw new PlatformError(ErrorCodes.FORBIDDEN, 'control plane: an archive is for whoever asked for it');
      if (fetchUntil(change, by, clock.now()) === undefined) throw new PlatformError(ErrorCodes.CONFLICT, 'control plane: the day to fetch this archive is over; ask for another');
      const tally: Tally = { leftOut: new Map(), notKnown: new Set(), originals: 0, runningTurns: 0 };
      const archive = ids.next('arc');
      const about = (): JsonObject => ({
        id: archive, change: id, originals: tally.originals, runningTurnsLeftOut: tally.runningTurns,
        leftOut: [...tally.leftOut].sort().map(([name, why]) => ({ name, why })), notKnown: [...tally.notKnown].sort(),
      });
      const body = leave({ scope, by, kind: 'tenant-archive', entries: ENTRIES, id: archive, asked: { change: id }, about, files: () => contentOf(deps, bundles, scope, tally) });
      return { name: `${scope.tenantId}-archive-${new Date(clock.now()).toISOString().slice(0, 10)}.tar`, body };
    },
  } satisfies Archives);
}
