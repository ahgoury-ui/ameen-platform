/**
 * What the operator's people do only in pairs: decide who the staff of a tenant are, erase a
 * tenant, bring one back from a bundle, and let a damaged ledger go on. The requests, the approvals
 * and the records are the platform's own, so that they outlive the tenant. See decision 0060.
 */
import { HOST_ASSIGN, HOST_CHANGE, ISSUER_CHANGE } from '@ameen/identity';
import { ErrorCodes, PlatformError, canonicalJson, isoTimestamp, platformScope, type Digest, type JsonObject, type JsonValue, type Tenant } from '@ameen/kernel';
import type { ChangeKind } from '@ameen/policy';
import { openBundle, type Bundle, type BundleContent } from '../bundle/format.js';
import type { Bundles } from '../bundle/import.js';
import { checkParts } from '../bundle/parts.js';
import type { ControlPlaneDeps } from '../deps.js';
import { invalid } from '../input.js';
import { only } from '../kinds.js';
import { checkTenantRecord } from './tenant-record.js';
import type { Decided, Tenants } from './tenants.js';

export const TENANT_IDENTITY = 'platform.tenant.identity';
export const TENANT_ERASE = 'platform.tenant.erase';
export const TENANT_RESTORE = 'platform.tenant.restore';
export const LEDGER_RECOVER = 'platform.ledger.recover';

/** How long a tenant must have been out of service before it is erased: longer than any work of it that was under way takes to end. */
export const QUIET_MS = 15 * 60_000;
const BUNDLES = 'control.bundles';
const TWO = { proposePermission: 'platform.tenants.manage', approvePermission: 'platform.tenants.manage', breakGlass: false } as const;

const conflict = (detail: string): PlatformError => new PlatformError(ErrorCodes.CONFLICT, `control plane: ${detail}`);
const textOf = (payload: JsonObject, key: string): string => {
  const value = payload[key];
  if (typeof value !== 'string' || value === '' || value.length > 256) throw invalid('this is not a change of this kind');
  return value;
};

export interface PlatformKinds {
  readonly kinds: readonly ChangeKind[];
  /** Opens a bundle of a tenant and keeps it with the platform, since the tenant is not there. Returns its digest. */
  takeBundle(tenantId: string, value: unknown): Promise<string>;
  /** What is in one that was kept, for whoever decides on it. */
  contentOf(tenantId: string, digest: string): Promise<BundleContent>;
}

function identityKind({ identity }: ControlPlaneDeps, tenants: Tenants): ChangeKind {
  const inner = (payload: JsonObject) => {
    only(payload, 'tenantId', 'change', 'content');
    const [name, content] = [textOf(payload, 'change'), payload['content']];
    // A name is taken from a tenant with the tenant's own kind of change, and given to it with the operator's.
    const kind = [HOST_ASSIGN, HOST_CHANGE, ISSUER_CHANGE].includes(name) ? identity.changes.kinds.find((one) => one.kind === name) : undefined;
    if (!kind || typeof content !== 'object' || content === null || Array.isArray(content) || (name === HOST_CHANGE && (content as JsonObject)['action'] !== 'unbind')) throw invalid('this is not a change of this kind');
    return { id: tenants.checkId(textOf(payload, 'tenantId')), kind, content: content as JsonObject };
  };
  return {
    kind: TENANT_IDENTITY, ...TWO,
    subjectOf: (payload) => (({ id, kind, content }) => `tenant:${id}/${kind.subjectOf(content)}`.slice(0, 256))(inner(payload)),
    async permits(_scope, who, payload) {
      const { id, kind, content } = inner(payload);
      const { tenant } = await tenants.known(id);
      await tenants.inside(tenant, async (scope) => kind.permits?.(scope, tenants.actingIn(who, tenant), content));
    },
    async apply(_scope, { payload, appliedBy }) {
      const { id, kind, content } = inner(payload);
      const { tenant } = await tenants.known(id);
      await tenants.inside(tenant, (scope) => kind.apply(scope, { payload: content, appliedBy }));
    },
  };
}

/** Who asked for a change of the platform and who approved it. */
async function decidedOn({ policy, reservedScope }: ControlPlaneDeps, changeId: string): Promise<Decided> {
  const request = await policy.approvals.get(reservedScope(platformScope()), changeId);
  return { reason: request?.reason ?? '', approvedBy: [request?.maker.id, request?.decision?.by.id].filter((id): id is string => id !== undefined) };
}

function eraseKind(deps: ControlPlaneDeps, tenants: Tenants): ChangeKind {
  const { platform, clock } = deps;
  const read = (payload: JsonObject): { readonly id: string; readonly version: number } => {
    only(payload, 'tenantId', 'version');
    if (!Number.isSafeInteger(payload['version'])) throw invalid('this is not a change of this kind');
    return { id: tenants.checkId(textOf(payload, 'tenantId')), version: payload['version'] as number };
  };
  const ready = async ({ id, version }: { readonly id: string; readonly version: number }): Promise<Tenant> => {
    const found = await tenants.known(id);
    if (found.version !== version) throw conflict('the tenant was changed since this was asked for');
    if (found.tenant.status !== 'suspended' && found.tenant.status !== 'deleted') throw conflict('a tenant in service is not erased; suspend it first');
    if (clock.now() - Date.parse(found.tenant.updatedAt) < QUIET_MS) throw conflict('the tenant was in service a moment ago; its work must have ended');
    return found.tenant;
  };
  return {
    kind: TENANT_ERASE, ...TWO,
    subjectOf: (payload) => `tenant:${read(payload).id}`,
    permits: async (_scope, _who, payload) => void (await ready(read(payload))),
    async apply(_scope, { id: changeId, payload, by }) {
      const wanted = read(payload);
      const tenant = await ready(wanted);
      const subject = `tenant:${tenant.id}`;
      await tenants.record('platform.tenant.erasing', by, subject, { changeId, displayName: tenant.displayName });
      await tenants.noteErasure(tenant.id, await decidedOn(deps, changeId));
      // From here on nobody can put it back into service. One that was interrupted is asked for again and goes on.
      await platform.tenants.put(platformScope(), { ...tenant, status: 'deleted' }, { ifVersion: wanted.version });
      await platform.tenants.erase(platformScope(), tenant.id);
      await tenants.record('platform.tenant.erased', by, subject, { changeId });
    },
  };
}

/** Bundles of tenants that are not there are kept under the platform's own id. */
function bundleShelf(deps: ControlPlaneDeps, bundles: Bundles) {
  const { storage, reservedScope } = deps;
  const docId = (tenantId: string, digest: string): string => `${tenantId}.${digest.slice('sha-256:'.length)}`;
  return {
    async take(tenantId: string, value: unknown): Promise<string> {
      const bundle = await openBundle(deps, value, tenantId);
      checkParts(bundles.parts, bundle.content);
      await storage.documents.put(reservedScope(platformScope()), BUNDLES, docId(tenantId, bundle.manifest.content), JSON.parse(canonicalJson(bundle as unknown as JsonValue)) as JsonObject);
      return bundle.manifest.content;
    },
    async load(tenantId: string, digest: string): Promise<Bundle> {
      const stored = await storage.documents.get<JsonObject>(reservedScope(platformScope()), BUNDLES, docId(tenantId, digest));
      if (!stored) throw new PlatformError(ErrorCodes.NOT_FOUND, 'control plane: there is no such bundle');
      const bundle = await openBundle(deps, stored.value, tenantId);
      if (bundle.manifest.content !== digest) throw invalid('this is another bundle');
      checkParts(bundles.parts, bundle.content);
      return bundle;
    },
  };
}

function restoreKind(deps: ControlPlaneDeps, tenants: Tenants, bundles: Bundles): ChangeKind {
  const { platform, clock } = deps;
  const shelf = bundleShelf(deps, bundles);
  const read = (payload: JsonObject): { readonly id: Tenant['id']; readonly digest: string } => {
    only(payload, 'tenantId', 'bundle');
    const digest = textOf(payload, 'bundle');
    if (!/^sha-256:[A-Za-z0-9_-]{43}$/.test(digest)) throw invalid('this is not a change of this kind');
    return { id: tenants.checkId(textOf(payload, 'tenantId')), digest };
  };
  /** The record the bundle asks for, checked as if an operator had written it: this deployment may have other packs or run elsewhere. */
  const recordOf = (bundle: Bundle, status: Tenant['status']): Omit<Tenant, 'id' | 'createdAt' | 'updatedAt'> => {
    const { id: _id, ...rest } = bundle.content['tenant'] as JsonObject;
    return checkTenantRecord(deps, { ...rest, status });
  };
  const place = async (id: Tenant['id']): Promise<Awaited<ReturnType<typeof platform.tenants.get>>> => {
    const found = await platform.tenants.get(platformScope(), id);
    if (found && found.tenant.status !== 'provisioning') throw conflict('there is a tenant with this id; a bundle is restored into an empty place');
    return found;
  };
  return {
    kind: TENANT_RESTORE, ...TWO,
    subjectOf: (payload) => `tenant:${read(payload).id}`,
    async permits(_scope, _who, payload) {
      const { id, digest } = read(payload);
      await place(id);
      recordOf(await shelf.load(id, digest), 'provisioning');
    },
    async apply(_scope, { id: changeId, payload, by }) {
      const { id, digest } = read(payload);
      const bundle = await shelf.load(id, digest);
      const found = await place(id);
      const now = isoTimestamp(clock);
      const tenant: Tenant = { id, ...recordOf(bundle, 'provisioning'), createdAt: found?.tenant.createdAt ?? now, updatedAt: now };
      await tenants.record('platform.tenant.restoring', by, `tenant:${id}`, { changeId, bundle: digest });
      const version = await platform.tenants.put(platformScope(), tenant, { ifVersion: found?.version ?? 0 });
      await tenants.beginAgain(tenant);
      const kept = await tenants.inside(tenant, (scope) => bundles.putInForce({ scope, bundle, by: tenants.actingIn(by, tenant), changeId, platform: true }));
      // Complete, and still not served: putting it into service is a step of its own.
      await platform.tenants.put(platformScope(), { ...tenant, status: 'suspended', updatedAt: isoTimestamp(clock) }, { ifVersion: version });
      await tenants.record('platform.tenant.restored', by, `tenant:${id}`, { changeId, bundle: digest, kept: [...kept] });
    },
  };
}

function recoverKind(deps: ControlPlaneDeps, tenants: Tenants): ChangeKind {
  const { trust } = deps;
  const read = (payload: JsonObject): { readonly id: string; readonly state: Digest } => {
    only(payload, 'tenantId', 'state');
    const state = payload['state'] as JsonObject | null;
    if (typeof state !== 'object' || state === null || typeof state['alg'] !== 'string' || typeof state['value'] !== 'string') throw invalid('this is not a change of this kind');
    return { id: tenants.checkId(textOf(payload, 'tenantId')), state: { alg: state['alg'], value: state['value'] } as Digest };
  };
  return {
    kind: LEDGER_RECOVER, ...TWO,
    subjectOf: (payload) => `ledger:${read(payload).id}`,
    async permits(_scope, _who, payload) {
      const { id, state } = read(payload);
      const { tenant } = await tenants.known(id);
      const damage = await tenants.inside(tenant, (scope) => trust.ledger.damage(scope));
      if (!damage.damaged || canonicalJson(damage.state as unknown as JsonValue) !== canonicalJson(state as unknown as JsonValue)) throw conflict('the ledger is not damaged in the way this was asked for');
      if (damage.beyondRecovery !== undefined) throw conflict(`the ledger cannot go on: ${damage.beyondRecovery}`);
    },
    async apply(_scope, change) {
      const { id, state } = read(change.payload);
      const { tenant } = await tenants.known(id);
      const { reason, approvedBy } = await decidedOn(deps, change.id);
      await tenants.record('platform.ledger.recovering', change.by, `ledger:${id}`, { changeId: change.id, state: { ...state }, approvedBy: [...approvedBy] });
      await tenants.inside(tenant, (scope) => trust.ledger.recover(scope, { state, reason, approvedBy }));
    },
  };
}

export function createPlatformKinds(deps: ControlPlaneDeps, tenants: Tenants, bundles: Bundles): PlatformKinds {
  const shelf = bundleShelf(deps, bundles);
  return {
    kinds: [identityKind(deps, tenants), eraseKind(deps, tenants), restoreKind(deps, tenants, bundles), recoverKind(deps, tenants)],
    takeBundle: shelf.take,
    contentOf: async (tenantId, digest) => (await shelf.load(tenantId, digest)).content,
  };
}
