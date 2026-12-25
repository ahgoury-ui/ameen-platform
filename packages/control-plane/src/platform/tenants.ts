/** What the operator does to a tenant from outside: reading and writing its record, and working inside it for a moment. */
import { ErrorCodes, PlatformError, isoTimestamp, platformScope, tenantScope, withTenant, type JsonObject, type Principal, type Tenant, type TenantScope } from '@ameen/kernel';
import { createShelf, readPackReference } from '@ameen/packs';
import { actorOf, type ControlPlaneDeps } from '../deps.js';
import { notFound } from '../sections/identity.js';
import { checkTenantId, checkTenantRecord } from './tenant-record.js';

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

export interface Tenants {
  /** `not_found` for an id nobody has, and for the platform's own. */
  known(id: string): Promise<Known>;
  put(id: string, value: JsonObject, version: number, by: Principal): Promise<Known>;
  /** Runs in the flow of a tenant, whatever its state. */
  inside<T>(tenant: Tenant, work: (scope: TenantScope) => Promise<T>): Promise<T>;
  /** Someone of the operator's, as the modules of one tenant see them. */
  actingIn(by: Principal, tenant: Tenant): Principal;
  record(type: string, by: Principal, subject: string, data: JsonObject): Promise<unknown>;
  /** Remembers that a tenant is being erased and who decided it, so that a later one with its id begins a ledger of its own. */
  noteErasure(id: Tenant['id'], decided: Decided): Promise<void>;
  /** Begins the ledger of a tenant that was just made, if one with its id was erased. */
  beginAgain(tenant: Tenant): Promise<void>;
  /** Refuses the id under which the platform keeps its own data. */
  checkId(id: string): Tenant['id'];
}

export function createTenants(deps: ControlPlaneDeps): Tenants {
  const { platform, storage, trust, clock, overlays, packs, reservedScope } = deps;
  const shelf = createShelf(packs);
  const checkId = (id: string): Tenant['id'] => {
    const checked = checkTenantId(id);
    if (checked === reservedScope(platformScope()).tenantId) throw notFound();
    return checked;
  };
  const inside: Tenants['inside'] = (tenant, work) => withTenant(tenant, () => work(tenantScope(tenant.id)));
  const record: Tenants['record'] = (type, by, subject, data) => trust.ledger.appendPlatform(platformScope(), { type, actor: actorOf(by), subject, data, occurredAt: isoTimestamp(clock) });

  /** A tenant is not moved to a version of a pack that its own adaptations do not fit: it would be out of service from that moment. */
  async function checkFit({ tenant }: Known, next: readonly string[]): Promise<void> {
    for (const reference of next) {
      const id = readPackReference(reference)?.id as string;
      const fit = await inside(tenant, (scope) => overlays.fit(scope, id));
      const verdict = fit?.versions.find(({ version }) => version === shelf.find(reference)?.version);
      if (verdict && !verdict.fits) throw new PlatformError(ErrorCodes.CONFLICT, `control plane: the overlay of this tenant does not fit ${id} ${verdict.version}`);
    }
  }

  const noteErasure: Tenants['noteErasure'] = async (id, { reason, approvedBy }) => void (await storage.documents.put(reservedScope(platformScope()), ERASED, id, { reason, approvedBy: [...approvedBy], at: isoTimestamp(clock) }));
  const beginAgain: Tenants['beginAgain'] = async (tenant) => {
    const erased = (await storage.documents.get<JsonObject>(reservedScope(platformScope()), ERASED, tenant.id))?.value as unknown as Decided | undefined;
    if (erased) await inside(tenant, (scope) => trust.ledger.begin(scope, erased));
  };

  return Object.freeze({
    inside, record, checkId, noteErasure, beginAgain,
    actingIn: (by, tenant) => Object.freeze({ ...by, tenantId: tenant.id }),
    async known(id) {
      const found = await platform.tenants.get(platformScope(), checkId(id));
      if (!found) throw notFound();
      return found;
    },
    async put(id, value, version, by) {
      const tenantId = checkId(id);
      const checked = checkTenantRecord(deps, value);
      const found = await platform.tenants.get(platformScope(), tenantId);
      if ((found?.version ?? 0) !== version) throw new PlatformError(ErrorCodes.CONFLICT, 'control plane: the tenant was changed since it was read');
      if (found?.tenant.status === 'deleted') throw new PlatformError(ErrorCodes.CONFLICT, 'control plane: this tenant is being erased');
      // Making one ready and putting it into service are two steps, so that nothing is served that was never looked at.
      if (!found && checked.status !== 'provisioning') throw new PlatformError(ErrorCodes.VALIDATION_FAILED, 'control plane: a new tenant starts as provisioning');
      if (found) await checkFit(found, checked.packIds);
      const now = isoTimestamp(clock);
      const tenant: Tenant = { id: tenantId, ...checked, createdAt: found?.tenant.createdAt ?? now, updatedAt: now };
      await record(found ? 'platform.tenant.changed' : 'platform.tenant.created', by, `tenant:${tenantId}`, { status: tenant.status, mode: tenant.mode, packIds: [...tenant.packIds], residency: tenant.residency as unknown as JsonObject, autonomyCeiling: tenant.autonomyCeiling });
      const written = await platform.tenants.put(platformScope(), tenant, { ifVersion: version });
      await beginAgain(tenant);
      return { tenant, version: written };
    },
  } satisfies Tenants);
}
