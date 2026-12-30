/**
 * Rule sets per tenant. A stored version never changes; one version at a time is active, named by
 * a pointer that also holds the digest of its content. Activation is a change that needs a second
 * person (`ACTIVATE_KIND`), except for the first rule set of a tenant.
 */
import {
  ErrorCodes,
  PlatformError,
  canonicalJson,
  tenantIdOf,
  type ActorRef,
  type JsonObject,
  type Principal,
  type TenantScope,
} from '@ameen/kernel';
import type { ApprovalInternals, ChangeKind, ChangeRequest } from './approvals.js';
import { actorOf, conflict, invalid, isConflict, iso, record, recordQuietly, unavailable, type PolicyDeps } from './common.js';
import { loadRuleSet, type LoadedRuleSet } from './rules/load.js';
import type { RuleSet } from './rules/types.js';

export const RULE_SETS = 'policy.rule-sets';
export const ACTIVE_NAMESPACE = 'policy.active';
export const ACTIVE_KEY = 'current';
export const ACTIVATE_KIND = 'policy.rule_set.activate';
const CACHE_ENTRIES = 256;

export interface StoredRuleSet {
  readonly version: string;
  readonly digest: string;
  readonly content: RuleSet;
  readonly storedAt: string;
  readonly storedBy: ActorRef;
}

export type ActivationAuthority = { readonly kind: 'approval'; readonly changeId: string } | { readonly kind: 'bootstrap' };

/** Which rule set decides now, and on whose authority it became so. */
export interface ActiveRuleSet {
  readonly version: string;
  readonly digest: string;
  readonly activatedAt: string;
  readonly activatedBy: ActorRef;
  readonly authority: ActivationAuthority;
  readonly previous?: { readonly version: string; readonly digest: string };
}

export interface RuleSets {
  /** Validates and stores a version. The same content again is accepted; other content under a stored version is `conflict`. */
  store(scope: TenantScope, content: unknown, by: Principal): Promise<StoredRuleSet>;
  get(scope: TenantScope, version: string): Promise<StoredRuleSet | undefined>;
  list(scope: TenantScope, options?: { readonly limit?: number; readonly cursor?: string }): Promise<{ readonly items: readonly Omit<StoredRuleSet, 'content'>[]; readonly cursor?: string }>;
  active(scope: TenantScope): Promise<ActiveRuleSet | undefined>;
  /** Asks for a stored version to become the active one. It becomes so when someone else approves and the change is applied. */
  requestActivation(scope: TenantScope, input: { readonly version: string; readonly reason: string; readonly maker: Principal }): Promise<ChangeRequest>;
  /** Activates a tenant's first rule set without a second person. Refused once any rule set is or was active. */
  bootstrap(scope: TenantScope, version: string, by: Principal): Promise<ActiveRuleSet>;
  /** The active rule set, validated and checked against the pointer's digest. `unavailable` when there is none or it cannot be trusted. */
  loadActive(scope: TenantScope): Promise<LoadedRuleSet>;
  /** Adds what must hold before a rule set is approved, however it comes: by its own change, in a bundle or with a connected system. */
  beforeApproval(check: ApprovalCheck): void;
  /** Refuses, by throwing, an approval of this rule set for which something is still missing. */
  ready(scope: TenantScope, who: Principal, target: VersionRef): Promise<void>;
  /** Activation as a kind of change. Already registered with the approvals of this package. */
  readonly changeKind: ChangeKind;
}

const summary = ({ content: _content, ...rest }: StoredRuleSet): Omit<StoredRuleSet, 'content'> => rest;

/** Throws when a rule set may not be approved yet. */
export type ApprovalCheck = (scope: TenantScope, who: Principal, target: VersionRef) => Promise<void>;

interface Context {
  readonly checks: ApprovalCheck[];
  readonly deps: PolicyDeps;
  readonly cache: Map<string, LoadedRuleSet>;
}

async function stored({ deps }: Context, scope: TenantScope, version: string): Promise<StoredRuleSet> {
  const found = typeof version === 'string' && version.length > 0 && version.length <= 64 ? await deps.storage.documents.get<JsonObject>(scope, RULE_SETS, version) : undefined;
  if (!found) throw new PlatformError(ErrorCodes.NOT_FOUND, 'no rule set is stored under this version');
  return found.value as unknown as StoredRuleSet;
}

/** The stored version, valid and still the content its digest names; refuses anything else. */
async function verified(context: Context, scope: TenantScope, version: string, digest: string): Promise<LoadedRuleSet> {
  const loaded = loadRuleSet((await stored(context, scope, version)).content, context.deps.crypto);
  if (loaded.digest !== digest || loaded.content.version !== version) throw new PlatformError(ErrorCodes.INTEGRITY_FAILED, 'the stored rule set is not the content that was approved');
  return loaded;
}

type VersionRef = { readonly version: string; readonly digest: string };

const sameRef = (left: VersionRef | undefined, right: VersionRef | null): boolean => (left === undefined || right === null ? left === undefined && right === null : left.version === right.version && left.digest === right.digest);

/**
 * Makes a stored version the active one. `replaces` is what the request was approved to replace:
 * when something else is active by now, the approval is about a state that no longer exists and is
 * void. The pointer is then written only if nobody changed it since it was read.
 */
async function activate(context: Context, scope: TenantScope, target: VersionRef, by: ActorRef, authority: ActivationAuthority, replaces: VersionRef | null): Promise<ActiveRuleSet> {
  const { deps } = context;
  const { version, digest } = target;
  await verified(context, scope, version, digest);
  const current = await deps.storage.kv.get<JsonObject>(scope, ACTIVE_NAMESPACE, ACTIVE_KEY);
  if (authority.kind === 'bootstrap' && current) throw conflict('a rule set is already active: activation needs an approval');
  const before = current?.value as unknown as ActiveRuleSet | undefined;
  const previous = before ? { version: before.version, digest: before.digest } : undefined;
  if (!sameRef(previous, replaces)) {
    await recordQuietly(deps, scope, 'policy.rule_set.activation_void', by, `rule-set:${version}`, { version, digest, authority: authority as unknown as JsonObject, replaces, active: previous ?? null });
    throw conflict('another rule set became active since this activation was asked for: it is void, and a new request is needed');
  }
  const pointer: ActiveRuleSet = { version, digest, activatedAt: iso(deps.clock.now()), activatedBy: by, authority, ...(previous ? { previous } : {}) };
  // Recorded first: a rule set never decides without the ledger saying since when and on whose authority.
  const type = authority.kind === 'bootstrap' ? 'policy.rule_set.bootstrapped' : 'policy.rule_set.activated';
  const { sequence } = await record(deps, scope, type, by, `rule-set:${version}`, { version, digest, authority: authority as unknown as JsonObject, previous: previous ?? null });
  try {
    await deps.storage.kv.set(scope, ACTIVE_NAMESPACE, ACTIVE_KEY, pointer as unknown as JsonObject, { ifVersion: current?.version ?? 0 });
  } catch (error) {
    // Someone else's activation got there first: the entry just written describes something that did not happen, and the ledger says so.
    if (isConflict(error)) await recordQuietly(deps, scope, 'policy.rule_set.record_void', by, `rule-set:${version}`, { version, digest, record: sequence });
    throw error;
  }
  return pointer;
}

async function store(context: Context, scope: TenantScope, content: unknown, by: Principal): Promise<StoredRuleSet> {
  const { deps } = context;
  await deps.identity.authorize(scope, by, 'policy.propose');
  const loaded = loadRuleSet(content, deps.crypto);
  const { version } = loaded.content;
  const existing = await deps.storage.documents.get<JsonObject>(scope, RULE_SETS, version);
  if (existing) {
    const value = existing.value as unknown as StoredRuleSet;
    if (value.digest !== loaded.digest) throw conflict('this version is already stored with other content: a stored version never changes');
    return value;
  }
  const value: StoredRuleSet = { version, digest: loaded.digest, content: loaded.content, storedAt: iso(deps.clock.now()), storedBy: actorOf(by) };
  await record(deps, scope, 'policy.rule_set.stored', value.storedBy, `rule-set:${version}`, { version, digest: loaded.digest });
  try {
    await deps.storage.documents.put(scope, RULE_SETS, version, JSON.parse(canonicalJson(value)) as JsonObject, { ifVersion: 0 });
  } catch (error) {
    // Someone stored this version at the same moment: theirs stands if it is the same content.
    if (!isConflict(error) || (await stored(context, scope, version)).digest !== loaded.digest) throw error;
  }
  return value;
}

async function loadActive(context: Context, scope: TenantScope): Promise<LoadedRuleSet> {
  const tenantId = tenantIdOf(scope);
  try {
    const pointer = (await context.deps.storage.kv.get<JsonObject>(scope, ACTIVE_NAMESPACE, ACTIVE_KEY))?.value as unknown as ActiveRuleSet | undefined;
    if (!pointer || typeof pointer.version !== 'string' || typeof pointer.digest !== 'string') throw unavailable('no rule set is active for this tenant');
    const key = `${tenantId}\u0000${pointer.version}\u0000${pointer.digest}`;
    let loaded = context.cache.get(key);
    if (!loaded) {
      loaded = await verified(context, scope, pointer.version, pointer.digest);
      if (context.cache.size >= CACHE_ENTRIES) context.cache.clear();
      context.cache.set(key, loaded);
    }
    return loaded;
  } catch (error) {
    throw unavailable('the active rule set cannot be loaded', error);
  }
}

const isRef = (value: unknown): value is VersionRef => {
  const ref = value as VersionRef | null;
  return typeof ref === 'object' && ref !== null && typeof ref.version === 'string' && ref.version.length > 0 && ref.version.length <= 64 && typeof ref.digest === 'string' && ref.digest.length <= 128;
};

/** The parts of an activation's content; `validation_failed` for anything else, also for a member that does not belong. */
function activationOf(payload: JsonObject): { target: VersionRef; replaces: VersionRef | null } {
  const { version, digest, replaces, ...rest } = payload;
  if (!isRef({ version, digest }) || (replaces !== null && !isRef(replaces)) || Object.keys(rest).length > 0) throw invalid('an activation names a version, its digest, and the version it replaces or null');
  const before = replaces as VersionRef | null;
  return { target: { version: version as string, digest: digest as string }, replaces: before && { version: before.version, digest: before.digest } };
}

async function ready({ checks }: Context, scope: TenantScope, who: Principal, target: VersionRef): Promise<void> {
  for (const check of checks) await check(scope, who, target);
}

function activationKind(context: Context): ChangeKind {
  return Object.freeze<ChangeKind>({
    kind: ACTIVATE_KIND,
    proposePermission: 'policy.propose',
    approvePermission: 'policy.approve',
    breakGlass: true,
    subjectOf: (payload) => `rule-set:${activationOf(payload).target.version}`,
    ready: (scope, who, payload) => ready(context, scope, who, activationOf(payload).target),
    apply: async (scope, change) => {
      const { target, replaces } = activationOf(change.payload);
      await activate(context, scope, target, change.appliedBy, { kind: 'approval', changeId: change.id }, replaces);
    },
  });
}

export function createRuleSets(deps: PolicyDeps, approvals: ApprovalInternals): RuleSets {
  const context: Context = { deps, cache: new Map(), checks: [] };
  const { storage } = deps;
  const changeKind = activationKind(context);
  approvals.register(changeKind);
  return {
    changeKind,
    store: (scope, content, by) => store(context, scope, content, by),
    get: async (scope, version) => (await storage.documents.get<JsonObject>(scope, RULE_SETS, version))?.value as unknown as StoredRuleSet | undefined,
    async list(scope, options = {}) {
      const page = await storage.documents.query<JsonObject>(scope, RULE_SETS, { orderBy: { field: 'storedAt', direction: 'desc' }, limit: options.limit ?? 50, ...(options.cursor === undefined ? {} : { cursor: options.cursor }) });
      return { items: page.items.map((item) => summary(item.value as unknown as StoredRuleSet)), ...(page.cursor === undefined ? {} : { cursor: page.cursor }) };
    },
    active: async (scope) => (await storage.kv.get<JsonObject>(scope, ACTIVE_NAMESPACE, ACTIVE_KEY))?.value as unknown as ActiveRuleSet | undefined,
    async requestActivation(scope, { version, reason, maker }) {
      const { digest } = await stored(context, scope, version);
      await verified(context, scope, version, digest);
      const active = (await storage.kv.get<JsonObject>(scope, ACTIVE_NAMESPACE, ACTIVE_KEY))?.value as unknown as ActiveRuleSet | undefined;
      // What is approved is "this version in place of that one": the request holds both, under one digest.
      const replaces = active ? { version: active.version, digest: active.digest } : null;
      return approvals.submit(scope, { kind: ACTIVATE_KIND, payload: { version, digest, replaces }, reason, maker });
    },
    async bootstrap(scope, version, by) {
      await deps.identity.authorize(scope, by, 'policy.approve');
      const { digest } = await stored(context, scope, version);
      return activate(context, scope, { version, digest }, actorOf(by), { kind: 'bootstrap' }, null);
    },
    beforeApproval: (check) => void context.checks.push(check),
    ready: (scope, who, target) => ready(context, scope, who, target),
    loadActive: (scope) => loadActive(context, scope),
  };
}
