/** What the operator does to a tenant from outside: reading and writing its record, and working inside it for a moment. */
import { ErrorCodes, PlatformError, canonicalJson, isPlatformError, isTrialId, isoTimestamp, platformScope, tenantScope, withTenant, type JsonObject, type Principal, type Tenant, type TenantScope } from '@ameen/kernel';
import { actorOf, type ControlPlaneDeps } from '../deps.js';
import { notFound } from '../sections/identity.js';
import { checkServed, checkTenantId, checkTenantRecord } from './tenant-record.js';

export interface Known {
  readonly tenant: Tenant;
  readonly version: number;
}

/** Two people and why. */
export interface Decided {
  readonly reason: string;
  readonly approvedBy: readonly string[];
}

const ERASED = 'control.erased';

/** The note of an erasure. It is for the one tenant that is made next under the id, and used up when that one's ledger has begun. */
interface Erased extends Decided {
  readonly at: string;
  readonly changeId: string;
  /** When the tenant it is for was made. */
  readonly usedBy?: string;
  readonly done?: true;
}

/** A tenant never goes back to `provisioning`, the state in which it may be written over by a bundle. `deleted` is not reached here. */
const NEXT: Readonly<Record<string, readonly string[]>> = { provisioning: ['provisioning', 'active', 'suspended'], active: ['active', 'suspended'], suspended: ['suspended', 'active'] };

export interface Tenants {
  /** `not_found` for an id nobody has, and for the platform's own. */
  known(id: string): Promise<Known>;
  /** The same for what two people decide about a tenant: nobody decides that about a trial, which is made and ended by itself. */
  decidedOn(id: string): Promise<Known>;
  put(id: string, value: JsonObject, version: number, by: Principal): Promise<Known>;
  /** Runs in the flow of a tenant, whatever its state. */
  inside<T>(tenant: Tenant, work: (scope: TenantScope) => Promise<T>): Promise<T>;
  /** Someone of the operator's, as the modules of one tenant see them. */
  actingIn(by: Principal, tenant: Tenant): Principal;
  record(type: string, by: Principal, subject: string, data: JsonObject): Promise<unknown>;
  /** Remembers that a tenant is being erased and who decided it, so that the next one with its id, and only that, begins a ledger of its own. */
  noteErasure(id: Tenant['id'], decided: Decided & { readonly changeId: string }): Promise<void>;
  /** Writes the record of a tenant over the one that was found, or makes the tenant when none was. Returns the version. */
  write(tenant: Tenant, found: Known | undefined): Promise<number>;
  /** What is at an id: the record, if there is one, and the last erasure. For a request that is made for a place as it is. */
  placeOf(id: Tenant['id']): Promise<JsonObject>;
  /** Refuses the id under which the platform keeps its own data. */
  checkId(id: string): Tenant['id'];
}

/** What is kept of an erased tenant, and the creation that uses it. */
function erasuresOf({ platform, storage, trust, reservedScope }: ControlPlaneDeps, inside: Tenants['inside']) {
  const noteOf = async (id: string): Promise<{ readonly note: Erased; readonly version: number } | undefined> => {
    const found = await storage.documents.get<JsonObject>(reservedScope(platformScope()), ERASED, id);
    return found && { note: found.value as unknown as Erased, version: found.version };
  };
  const keepNote = async (id: string, note: Erased, ifVersion?: number): Promise<number> => (await storage.documents.put(reservedScope(platformScope()), ERASED, id, note as unknown as JsonObject, ifVersion === undefined ? {} : { ifVersion })).version;

  /**
   * The ledger of a tenant that was erased begins again once, for the tenant made next. The note is
   * given to that tenant before it exists; only a creation that was cut off is finished later. A
   * ledger that is found empty at any other time is damaged, whatever was erased before.
   */
  const write: Tenants['write'] = async (tenant, found) => {
    const erased = await noteOf(tenant.id);
    const open = erased !== undefined && erased.note.done === undefined && (found === undefined || erased.note.usedBy === tenant.createdAt);
    const mine = open ? { ...erased.note, usedBy: tenant.createdAt } : undefined;
    const noted = mine && (await keepNote(tenant.id, mine, erased?.version));
    const version = await platform.tenants.put(platformScope(), tenant, { ifVersion: found?.version ?? 0 });
    if (mine) {
      await inside(tenant, (scope) => trust.ledger.begin(scope, { reason: mine.reason, approvedBy: mine.approvedBy }));
      await keepNote(tenant.id, { ...mine, done: true }, noted);
    }
    return version;
  };
  return { noteOf, keepNote, write };
}

/** A trial is made and ended by itself (../trials/): nobody decides anything about one in the way of a tenant, and nobody takes an id of its form. */
export function notOfTrial(id: string): void {
  if (isTrialId(id)) throw new PlatformError(ErrorCodes.CONFLICT, 'control plane: this is the id of a trial; one is made by signing up, and can only be ended');
}

export function createTenants(deps: ControlPlaneDeps): Tenants {
  const { platform, trust, clock, registry, reservedScope } = deps;
  const checkId = (id: string): Tenant['id'] => {
    const checked = checkTenantId(id);
    if (checked === reservedScope(platformScope()).tenantId) throw notFound();
    return checked;
  };
  const inside: Tenants['inside'] = (tenant, work) => withTenant(tenant, () => work(tenantScope(tenant.id)));
  const { noteOf, keepNote, write } = erasuresOf(deps, inside);
  const record: Tenants['record'] = (type, by, subject, data) => trust.ledger.appendPlatform(platformScope(), { type, actor: actorOf(by), subject, data, occurredAt: isoTimestamp(clock) });

  /** A tenant is not given packs that cannot be served together, nor moved to a version that its own adaptations do not fit: it would be out of service from that moment. */
  async function checkPacks(found: Known | undefined, next: readonly string[]): Promise<void> {
    await checkServed(deps, next);
    if (!found) return;
    try {
      await inside(found.tenant, (scope) => registry.tryPacks(next, scope));
    } catch (error) {
      if (isPlatformError(error)) throw new PlatformError(ErrorCodes.CONFLICT, `control plane: ${error.message}`);
      throw error;
    }
  }

  return Object.freeze({
    inside, record, checkId, write,
    noteErasure: async (id, { reason, approvedBy, changeId }) => void (await keepNote(id, { reason, approvedBy: [...approvedBy], changeId, at: isoTimestamp(clock) })),
    async placeOf(id) {
      const [found, erased] = [await platform.tenants.get(platformScope(), id), await noteOf(id)];
      return { record: found ? { madeAt: found.tenant.createdAt, version: found.version } : null, erased: erased?.note.changeId ?? null };
    },
    actingIn: (by, tenant) => Object.freeze({ ...by, tenantId: tenant.id }),
    async decidedOn(id) {
      notOfTrial(id);
      return this.known(id);
    },
    async known(id) {
      const found = await platform.tenants.get(platformScope(), checkId(id));
      if (!found) throw notFound();
      return found;
    },
    async put(id, value, version, by) {
      const tenantId = checkId(id);
      notOfTrial(tenantId);
      const checked = checkTenantRecord(deps, value);
      const found = await platform.tenants.get(platformScope(), tenantId);
      if ((found?.version ?? 0) !== version) throw new PlatformError(ErrorCodes.CONFLICT, 'control plane: the tenant was changed since it was read');
      if (found?.tenant.status === 'deleted') throw new PlatformError(ErrorCodes.CONFLICT, 'control plane: this tenant is being erased');
      // Making one ready and putting it into service are two steps, so that nothing is served that was never looked at.
      if (!found && checked.status !== 'provisioning') throw new PlatformError(ErrorCodes.VALIDATION_FAILED, 'control plane: a new tenant starts as provisioning');
      if (found && !NEXT[found.tenant.status]?.includes(checked.status)) throw new PlatformError(ErrorCodes.CONFLICT, `control plane: a tenant that is ${found.tenant.status} does not become ${checked.status}`);
      // A tenant whose packs cannot be served can still be taken out of service, but not put into it.
      const same = found !== undefined && canonicalJson(found.tenant.packIds) === canonicalJson(checked.packIds);
      if (!same || (checked.status === 'active' && found.tenant.status !== 'active')) await checkPacks(found, checked.packIds);
      const now = isoTimestamp(clock);
      const tenant: Tenant = { id: tenantId, ...checked, createdAt: found?.tenant.createdAt ?? now, updatedAt: now };
      await record(found ? 'platform.tenant.changed' : 'platform.tenant.created', by, `tenant:${tenantId}`, { status: tenant.status, mode: tenant.mode, packIds: [...tenant.packIds], residency: tenant.residency as unknown as JsonObject, autonomyCeiling: tenant.autonomyCeiling });
      return { tenant, version: await write(tenant, found) };
    },
  } satisfies Tenants);
}
