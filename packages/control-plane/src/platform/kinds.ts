/**
 * What the operator's people do only in pairs: decide who the staff of a tenant are, erase a
 * tenant, bring one back from a bundle, let a damaged ledger go on, and bring a model closer to the customers. The requests, the approvals
 * and the records are the platform's own, so that they outlive the tenant. See decision 0060.
 */
import { HOST_ASSIGN, HOST_CHANGE, ISSUER_CHANGE, type Permission } from '@ameen/identity';
import { ErrorCodes, PlatformError, canonicalJson, isoTimestamp, platformScope, type Digest, type JsonObject, type JsonValue, type Principal, type Tenant } from '@ameen/kernel';
import type { ChangeKind } from '@ameen/policy';
import type { Bundle, BundleContent } from '../bundle/format.js';
import type { Bundles } from '../bundle/import.js';
import type { ControlPlaneDeps } from '../deps.js';
import { invalid } from '../input.js';
import { only } from '../kinds.js';
import { identityContent, type SeenChange } from '../sections/identity-content.js';
import type { TenantUsage } from '../metering/usage.js';
import { MODEL_ADVANCE, modelKind } from './models.js';
import { planKinds, type Catalogue } from './plans.js';
import { createBundleShelf, type BundleShelf } from './shelf.js';
import { checkServed, checkTenantRecord } from './tenant-record.js';
import { notOfTrial, type Decided, type Known, type Tenants } from './tenants.js';

export const TENANT_IDENTITY = 'platform.tenant.identity';
export const TENANT_ERASE = 'platform.tenant.erase';
export const TENANT_RESTORE = 'platform.tenant.restore';
export const LEDGER_RECOVER = 'platform.ledger.recover';

/** How long a tenant must have been out of service before it is erased: longer than any work of it that was under way takes to end. */
export const QUIET_MS = 15 * 60_000;
export const TWO = { proposePermission: 'platform.tenants.manage', approvePermission: 'platform.tenants.manage', breakGlass: false } as const;

export const conflict = (detail: string): PlatformError => new PlatformError(ErrorCodes.CONFLICT, `control plane: ${detail}`);
const textOf = (payload: JsonObject, key: string): string => {
  const value = payload[key];
  if (typeof value !== 'string' || value === '' || value.length > 256) throw invalid('this is not a change of this kind');
  return value;
};

export interface PlatformKinds {
  readonly kinds: readonly ChangeKind[];
  readonly catalogue: Catalogue;
  /** Bundles of tenants that are not there. */
  readonly shelf: BundleShelf;
  /** What a change would do and what is there now, for whoever decides on it. Nothing for one whose tenant or bundle is gone. */
  readonly contents: Readonly<Record<string, { readonly reads: readonly Permission[]; readonly look: (payload: JsonObject) => Promise<SeenChange | undefined> }>>;
}

/**
 * The tenant a change is about: the id, and when the tenant with that id was made. An id can be
 * given again after an erasure, and what two people decided about one tenant is not about the next.
 */
export function readAbout(tenants: Tenants, payload: JsonObject): { readonly id: Tenant['id']; readonly madeAt: string } {
  return { id: tenants.checkId(textOf(payload, 'tenantId')), madeAt: textOf(payload, 'madeAt') };
}

export async function sameTenant(tenants: Tenants, { id, madeAt }: ReturnType<typeof readAbout>): Promise<Known> {
  const found = await tenants.decidedOn(id);
  if (found.tenant.createdAt !== madeAt) throw conflict('this was asked for another tenant, which had this id before');
  return found;
}

function identityKind({ identity }: ControlPlaneDeps, tenants: Tenants): ChangeKind & { readonly inner: (payload: JsonObject) => { readonly about: ReturnType<typeof readAbout>; readonly content: JsonObject } } {
  const inner = (payload: JsonObject) => {
    only(payload, 'tenantId', 'madeAt', 'change', 'content');
    const [name, content] = [textOf(payload, 'change'), payload['content']];
    // A name is taken from a tenant with the tenant's own kind of change, and given to it with the operator's.
    const kind = [HOST_ASSIGN, HOST_CHANGE, ISSUER_CHANGE].includes(name) ? identity.changes.kinds.find((one) => one.kind === name) : undefined;
    if (!kind || typeof content !== 'object' || content === null || Array.isArray(content) || (name === HOST_CHANGE && (content as JsonObject)['action'] !== 'unbind')) throw invalid('this is not a change of this kind');
    return { about: readAbout(tenants, payload), kind, content: content as JsonObject };
  };
  return {
    kind: TENANT_IDENTITY, ...TWO, inner,
    subjectOf: (payload) => (({ about: { id }, kind, content }) => `tenant:${id}/${kind.subjectOf(content)}`.slice(0, 256))(inner(payload)),
    async permits(_scope, who, payload) {
      const { about, kind, content } = inner(payload);
      const { tenant } = await sameTenant(tenants, about);
      await tenants.inside(tenant, async (scope) => kind.permits?.(scope, tenants.actingIn(who, tenant), content));
    },
    async apply(_scope, { payload, appliedBy }) {
      const { about, kind, content } = inner(payload);
      const { tenant } = await sameTenant(tenants, about);
      await tenants.inside(tenant, (scope) => kind.apply(scope, { payload: content, appliedBy }));
    },
  };
}

/** Who asked for a change of the platform and who approved it. */
async function decidedOn({ policy, reservedScope }: ControlPlaneDeps, changeId: string): Promise<Decided & { readonly changeId: string }> {
  const request = await policy.approvals.get(reservedScope(platformScope()), changeId);
  return { changeId, reason: request?.reason ?? '', approvedBy: [request?.maker.id, request?.decision?.by.id].filter((id): id is string => id !== undefined) };
}

/**
 * Erases a tenant that has been out of service for long enough, whoever decided it. `data` is on
 * record with it. `onWay` runs once nobody can put the tenant back into service any more. One that
 * was interrupted is called again and goes on.
 */
export async function eraseTenant({ platform }: ControlPlaneDeps, { tenants, shelf, usage }: { readonly tenants: Tenants; readonly shelf: BundleShelf; readonly usage: Pick<TenantUsage, 'settle'> }, { tenant, version: read }: Known, by: Principal, data: JsonObject, onWay: () => Promise<void> = async () => undefined): Promise<void> {
  const subject = `tenant:${tenant.id}`;
  await tenants.record('platform.tenant.erasing', by, subject, { ...data, displayName: tenant.displayName });
  const version = await platform.tenants.put(platformScope(), { ...tenant, status: 'deleted' }, { ifVersion: read });
  // While its ledger is still there: what it used, and the invoice for it. Trouble with that does not hold an erasure up.
  await usage.settle(tenant).catch(() => tenants.record('platform.tenant.usage_not_settled', by, subject, data));
  // Not before that write has won: a note without an erasure would let a ledger begin again that nobody erased.
  await onWay();
  await shelf.forget(tenant.id);
  await platform.tenants.erase(platformScope(), tenant.id, { ifVersion: version });
  await tenants.record('platform.tenant.erased', by, subject, data);
}

/** Long enough out of service that nothing of it is under way any more. */
export const isQuiet = ({ clock }: Pick<ControlPlaneDeps, 'clock'>, { updatedAt }: Tenant): boolean => clock.now() - Date.parse(updatedAt) >= QUIET_MS;

function eraseKind(deps: ControlPlaneDeps, tenants: Tenants, shelf: BundleShelf, usage: Pick<TenantUsage, 'settle'>): ChangeKind {
  const read = (payload: JsonObject): ReturnType<typeof readAbout> & { readonly version: number } => {
    only(payload, 'tenantId', 'madeAt', 'version');
    if (!Number.isSafeInteger(payload['version'])) throw invalid('this is not a change of this kind');
    return { ...readAbout(tenants, payload), version: payload['version'] as number };
  };
  const ready = async (wanted: ReturnType<typeof read>): Promise<Known> => {
    const found = await sameTenant(tenants, wanted);
    if (found.version !== wanted.version) throw conflict('the tenant was changed since this was asked for');
    if (found.tenant.status !== 'suspended' && found.tenant.status !== 'deleted') throw conflict('a tenant in service is not erased; suspend it first');
    if (!isQuiet(deps, found.tenant)) throw conflict('the tenant was in service a moment ago; its work must have ended');
    return found;
  };
  return {
    kind: TENANT_ERASE, ...TWO,
    subjectOf: (payload) => `tenant:${read(payload).id}`,
    permits: async (_scope, _who, payload) => void (await ready(read(payload))),
    async apply(_scope, { id: changeId, payload, by }) {
      const known = await ready(read(payload));
      await eraseTenant(deps, { tenants, shelf, usage }, known, by, { changeId }, async () => tenants.noteErasure(known.tenant.id, await decidedOn(deps, changeId)));
    },
  };
}

function restoreKind(deps: ControlPlaneDeps, tenants: Tenants, bundles: Bundles, shelf: BundleShelf): ChangeKind {
  const { platform, clock } = deps;
  const read = (payload: JsonObject): { readonly id: Tenant['id']; readonly digest: string; readonly over: JsonValue } => {
    only(payload, 'tenantId', 'bundle', 'over');
    const digest = textOf(payload, 'bundle');
    if (!/^sha-256:[A-Za-z0-9_-]{43}$/.test(digest)) throw invalid('this is not a change of this kind');
    const id = tenants.checkId(textOf(payload, 'tenantId'));
    notOfTrial(id);
    return { id, digest, over: payload['over'] ?? null };
  };
  /** The record the bundle asks for, checked as if an operator had written it: this deployment may have other packs or run elsewhere. */
  const recordOf = async (bundle: Bundle, status: Tenant['status']): Promise<Omit<Tenant, 'id' | 'createdAt' | 'updatedAt'>> => {
    const { id: _id, ...rest } = bundle.content['tenant'] as JsonObject;
    const checked = checkTenantRecord(deps, { ...rest, status });
    await checkServed(deps, checked.packIds);
    return checked;
  };
  /** The empty place the request was made for: not one that was filled and emptied again since. */
  const place = async ({ id, over }: ReturnType<typeof read>): Promise<Awaited<ReturnType<typeof platform.tenants.get>>> => {
    const found = await platform.tenants.get(platformScope(), id);
    if (canonicalJson(await tenants.placeOf(id)) !== canonicalJson(over)) throw conflict('there was another tenant with this id, or this one was changed, since this was asked for');
    if (found && found.tenant.status !== 'provisioning') throw conflict('there is a tenant with this id; a bundle is restored into an empty place');
    return found;
  };
  return {
    kind: TENANT_RESTORE, ...TWO,
    subjectOf: (payload) => `tenant:${read(payload).id}`,
    async permits(_scope, _who, payload) {
      const wanted = read(payload);
      const { id, digest } = wanted;
      await place(wanted);
      await recordOf(await shelf.load(id, digest), 'provisioning');
    },
    async apply(_scope, { id: changeId, payload, by }) {
      const wanted = read(payload);
      const { id, digest } = wanted;
      const bundle = await shelf.load(id, digest);
      const found = await place(wanted);
      const now = isoTimestamp(clock);
      const tenant: Tenant = { id, ...(await recordOf(bundle, 'provisioning')), createdAt: found?.tenant.createdAt ?? now, updatedAt: now };
      await tenants.record('platform.tenant.restoring', by, `tenant:${id}`, { changeId, bundle: digest });
      const version = await tenants.write(tenant, found);
      const kept = await tenants.inside(tenant, (scope) => bundles.putInForce({ scope, bundle, by: tenants.actingIn(by, tenant), changeId, platform: true }));
      // Complete, and still not served: putting it into service is a step of its own.
      await platform.tenants.put(platformScope(), { ...tenant, status: 'suspended', updatedAt: isoTimestamp(clock) }, { ifVersion: version });
      await tenants.record('platform.tenant.restored', by, `tenant:${id}`, { changeId, bundle: digest, kept: [...kept] });
    },
  };
}

function recoverKind(deps: ControlPlaneDeps, tenants: Tenants): ChangeKind {
  const { trust } = deps;
  const read = (payload: JsonObject): ReturnType<typeof readAbout> & { readonly state: Digest } => {
    only(payload, 'tenantId', 'madeAt', 'state');
    const state = payload['state'] as JsonObject | null;
    if (typeof state !== 'object' || state === null || typeof state['alg'] !== 'string' || typeof state['value'] !== 'string') throw invalid('this is not a change of this kind');
    return { ...readAbout(tenants, payload), state: { alg: state['alg'], value: state['value'] } as Digest };
  };
  return {
    kind: LEDGER_RECOVER, ...TWO,
    subjectOf: (payload) => `ledger:${read(payload).id}`,
    async permits(_scope, _who, payload) {
      const { state, ...about } = read(payload);
      const { tenant } = await sameTenant(tenants, about);
      const damage = await tenants.inside(tenant, (scope) => trust.ledger.damage(scope));
      if (!damage.damaged || canonicalJson(damage.state as unknown as JsonValue) !== canonicalJson(state as unknown as JsonValue)) throw conflict('the ledger is not damaged in the way this was asked for');
      if (damage.beyondRecovery !== undefined) throw conflict(`the ledger cannot go on: ${damage.beyondRecovery}`);
    },
    async apply(_scope, change) {
      const { state, ...about } = read(change.payload);
      const { id } = about;
      const { tenant } = await sameTenant(tenants, about);
      const { reason, approvedBy } = await decidedOn(deps, change.id);
      await tenants.record('platform.ledger.recovering', change.by, `ledger:${id}`, { changeId: change.id, state: { ...state }, approvedBy: [...approvedBy] });
      await tenants.inside(tenant, (scope) => trust.ledger.recover(scope, { state, reason, approvedBy }));
    },
  };
}

/** What each of these changes would do. The tenant is the one the request is bound to, or nothing is shown of it. */
function contentsOf(deps: ControlPlaneDeps, tenants: Tenants, shelf: BundleShelf, inner: ReturnType<typeof identityKind>['inner']): PlatformKinds['contents'] {
  const { identity, trust } = deps;
  const gone = (error: unknown): undefined => {
    if (error instanceof PlatformError && (error.code === ErrorCodes.NOT_FOUND || error.code === ErrorCodes.CONFLICT)) return undefined;
    throw error;
  };
  const about = async <T>(payload: JsonObject, look: (known: Known) => Promise<T>): Promise<T | undefined> => {
    const known = await sameTenant(tenants, readAbout(tenants, payload)).catch(gone);
    return known && look(known);
  };
  return {
    // Who signs in at a tenant, and a whole bundle, nobody of the operator's reads by themselves: they are for those who may decide.
    [TENANT_IDENTITY]: { reads: ['platform.tenants.manage'], look: (payload) => {
      // Read before the tenant is entered: in there nothing of the platform can be asked.
      const [kind, { content }] = [textOf(payload, 'change'), inner(payload)];
      return about(payload, ({ tenant }) => tenants.inside(tenant, (scope) => identityContent(identity, scope, kind, content)));
    } },
    [TENANT_ERASE]: { reads: ['platform.tenants.read'], look: (payload) => about(payload, async ({ tenant, version }) => ({ current: tenant, wanted: null, ...(version === payload['version'] ? {} : { outdated: true }) })) },
    [TENANT_RESTORE]: { reads: ['platform.tenants.manage'], look: async (payload) => {
      const id = tenants.checkId(textOf(payload, 'tenantId'));
      const wanted: BundleContent | undefined = await shelf.load(id, textOf(payload, 'bundle')).then(({ content }) => content, gone);
      return wanted && { current: null, wanted, ...(canonicalJson(await tenants.placeOf(id)) === canonicalJson(payload['over'] ?? null) ? {} : { outdated: true }) };
    } },
    [LEDGER_RECOVER]: { reads: ['platform.audit.read'], look: (payload) => about(payload, async ({ tenant }) => {
      const damage = await tenants.inside(tenant, (scope) => trust.ledger.damage(scope));
      return { current: damage, wanted: null, ...(canonicalJson(damage.state as unknown as JsonValue) === canonicalJson(payload['state'] ?? null) ? {} : { outdated: true }) };
    }) },
  };
}

export function createPlatformKinds(deps: ControlPlaneDeps, tenants: Tenants, bundles: Bundles, usage: TenantUsage): PlatformKinds {
  const shelf = createBundleShelf(deps, bundles);
  const { inner, ...identity } = identityKind(deps, tenants);
  const model = modelKind(deps);
  const plans = planKinds(deps, tenants);
  return {
    kinds: [identity, eraseKind(deps, tenants, shelf, usage), restoreKind(deps, tenants, bundles, shelf), recoverKind(deps, tenants), model.kind, ...plans.kinds],
    catalogue: plans.catalogue,
    shelf,
    contents: { ...contentsOf(deps, tenants, shelf, inner), [MODEL_ADVANCE]: { reads: ['platform.tenants.read'], look: model.look }, ...plans.contents },
  };
}
