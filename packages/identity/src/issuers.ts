/**
 * The token issuers a tenant accepts, and the ones the platform itself accepts. A tenant's issuer
 * is stored under the tenant and entered in the directory, so that a token can be traced from its
 * `iss` to the one tenant that configured it. An issuer belongs to at most one tenant.
 */
import { canonicalJson, tenantIdOf, tenantScope, type ActorRef, type JsonObject, type Principal, type TenantId, type TenantScope } from '@ameen/kernel';
import { checkedText, conflict, invalid, isConflict, iso, keyOf, recordedChange, type IdentityDeps, type Outside } from './common.js';
import { SUBJECT_KINDS, checkIssuerConfig, type IssuerConfig } from './issuer-config.js';
import { actorOf, checkRoleNames, type Roles } from './roles.js';

export const ISSUERS = 'identity.issuers';
/** One entry per kind of subject, naming the issuer that signs it in: the one that counts. */
export const ISSUER_SLOTS = 'identity.issuer-slots';
/** An issuer may map up to this many of its own role names. */
const MAX_ROLE_MAP = 64;
export const ISSUER_KIND = 'oidc-issuer';

export interface StoredIssuer {
  readonly config: IssuerConfig;
  readonly updatedAt: string;
  readonly updatedBy: ActorRef;
  /** It counts only while the place for its kind names it. Absent on entries written before there were places. */
  readonly placed?: true;
}

/** An issuer's configuration and whose it is: one tenant's, or the platform's own. */
export interface LocatedIssuer {
  readonly config: IssuerConfig;
  readonly tenantId?: TenantId;
  readonly platform: boolean;
}

export interface Issuers {
  /**
   * Adds an issuer to the scope's tenant, or replaces its configuration. One issuer per kind of
   * subject. Needs `identity.manage` and `platform.tenants.manage`: who an issuer signs in, with
   * which keys and which roles, decides who everybody in the tenant is. The tenant's own staff make
   * the change as a request that a second person approves (`identity.issuer.change`). Putting the configuration an
   * issuer already has changes nothing and needs `identity.manage` only.
   */
  put(scope: TenantScope, config: unknown, by: Principal): Promise<IssuerConfig>;
  /** Needs `identity.manage`. An issuer name that is another tenant's by now is left alone. */
  remove(scope: TenantScope, issuer: string, by: Principal): Promise<boolean>;
  list(scope: TenantScope): Promise<readonly IssuerConfig[]>;
}

export interface IssuerInternals extends Issuers {
  /** Whose issuer this is, from the directory. Called outside any tenant's flow. */
  locate(issuer: string): Promise<LocatedIssuer | undefined>;
  /** The issuer as the scope's tenant accepts it: its own, or the platform's. */
  within(scope: TenantScope, issuer: string): Promise<LocatedIssuer | undefined>;
  /** The configuration as a tenant may have it, or `validation_failed`. */
  check(config: unknown): IssuerConfig;
  /** The digest of the configuration an issuer has now; `null` when the tenant does not have it. */
  digest(scope: TenantScope, issuer: string): Promise<string | null>;
  /** `put` and `remove` for a change that two people approved, made only over what it was approved against. Not handed out of the package. */
  write(scope: TenantScope, config: unknown, actor: ActorRef, replaces: string | null): Promise<IssuerConfig>;
  erase(scope: TenantScope, issuer: string, actor: ActorRef, replaces: string | null): Promise<boolean>;
}

/** The platform's own issuers: staff and services of the operator, never customers. */
export function checkPlatformIssuers(inputs: readonly unknown[]): Map<string, IssuerConfig> {
  const byName = new Map<string, IssuerConfig>();
  for (const input of inputs) {
    const config = checkIssuerConfig(input);
    if (config.subjectKind !== 'staff' && config.subjectKind !== 'service') throw invalid('a platform issuer signs in staff or services');
    checkRoleNames(Object.values(config.roleMap ?? {}), 'platform', MAX_ROLE_MAP);
    if (byName.has(config.issuer)) throw invalid('a platform issuer is configured twice');
    byName.set(config.issuer, config);
  }
  return byName;
}

/** What is stored is checked again when it is read: a record that no longer passes is no issuer. */
function readStored(value: unknown): IssuerConfig | undefined {
  try {
    return checkIssuerConfig((value as StoredIssuer | undefined)?.config);
  } catch {
    return undefined;
  }
}

/** Whether a stored issuer signs anybody in: the place for its kind names it. */
async function counts(deps: IdentityDeps, scope: TenantScope, value: JsonObject | undefined, key: string, config: IssuerConfig): Promise<boolean> {
  if (value?.['placed'] !== true) return true;
  return (await deps.storage.kv.get<JsonObject>(scope, ISSUER_SLOTS, config.subjectKind))?.value['issuer'] === key;
}

/** The issuers that count. */
async function listStored(deps: IdentityDeps, scope: TenantScope): Promise<IssuerConfig[]> {
  const page = await deps.storage.kv.list(scope, ISSUERS, { limit: 100 });
  const found: IssuerConfig[] = [];
  for (const { key, value } of page.items) {
    const config = readStored(value);
    if (config && (await counts(deps, scope, value as JsonObject, key, config))) found.push(config);
  }
  return found;
}

interface Parts {
  readonly deps: IdentityDeps;
  readonly outside: Outside;
  readonly roles: Pick<Roles, 'authorize'>;
  readonly platform: ReadonlyMap<string, IssuerConfig>;
}

const ownerOf = (parts: Parts, key: string): Promise<TenantId | undefined> => parts.outside((platformScope) => parts.deps.platform.directory.resolve(platformScope, ISSUER_KIND, key));

/** Whether the issuer that has a place is one the tenant has. A place whose issuer is gone was left by a removal that stopped half way. */
async function placeOf(deps: IdentityDeps, scope: TenantScope, config: IssuerConfig, key: string): Promise<number> {
  const taken = conflict(`this tenant already has an issuer for ${config.subjectKind}`);
  if ((await listStored(deps, scope)).some((other) => other.issuer !== config.issuer && other.subjectKind === config.subjectKind)) throw taken;
  const slot = await deps.storage.kv.get<JsonObject>(scope, ISSUER_SLOTS, config.subjectKind);
  if (slot !== undefined && slot.value['issuer'] !== key && (await deps.storage.kv.get(scope, ISSUERS, String(slot.value['issuer']))) !== undefined) throw taken;
  return slot?.version ?? 0;
}

/** Gives back every place that names an issuer, whatever kind it was taken for. */
async function freeSlots(deps: IdentityDeps, scope: TenantScope, key: string): Promise<void> {
  for (const kind of SUBJECT_KINDS) await freeSlot(deps, scope, kind, key);
}

/** What of an issuer's configuration goes into the ledger: enough to see that the keys or the role map changed, and to compare with what is configured. */
function factsOf(deps: IdentityDeps, config: IssuerConfig): JsonObject {
  const digest = (value: unknown): string => `sha-256:${deps.crypto.hash('sha-256', canonicalJson(value as JsonObject)).value}`;
  return {
    issuer: config.issuer, subjectKind: config.subjectKind, algorithms: [...config.algorithms], audiences: [...config.audiences],
    keys: config.jwksUri ?? 'inline', keysDigest: digest(config.jwksUri ?? config.jwks ?? null),
    roleClaim: config.roleClaim ?? null, roleMapDigest: digest(config.roleMap ?? {}), roleMapSize: Object.keys(config.roleMap ?? {}).length, labelClaim: config.labelClaim ?? null, labelMapDigest: digest(config.labelMap ?? {}),
    configDigest: digest(config),
  };
}

async function freeSlot(deps: IdentityDeps, scope: TenantScope, subjectKind: string, key: string): Promise<void> {
  const slot = await deps.storage.kv.get<JsonObject>(scope, ISSUER_SLOTS, subjectKind);
  if (slot?.value['issuer'] === key) await deps.storage.kv.delete(scope, ISSUER_SLOTS, subjectKind, { ifVersion: slot.version });
}

const same = (a: IssuerConfig | undefined, b: IssuerConfig): boolean => a !== undefined && canonicalJson(a as unknown as JsonObject) === canonicalJson(b as unknown as JsonObject);
const configDigest = (deps: IdentityDeps, config: IssuerConfig | undefined): string | null => (config === undefined ? null : `sha-256:${deps.crypto.hash('sha-256', canonicalJson(config as unknown as JsonObject)).value}`);

/** What a change was decided on is still in force; for a change that a second person approved some time ago. */
function assertReplaces(deps: IdentityDeps, current: IssuerConfig | undefined, replaces: string | null | undefined): void {
  if (replaces !== undefined && replaces !== configDigest(deps, current)) throw conflict('the issuer is no longer the one this change was approved against');
}

function checkForTenant(parts: Parts, input: unknown): IssuerConfig {
  const config = checkIssuerConfig(input);
  // A tenant maps to its own roles only: no token of a tenant's issuer carries a platform role.
  checkRoleNames(Object.values(config.roleMap ?? {}), 'tenant', MAX_ROLE_MAP);
  if (parts.platform.has(config.issuer)) throw conflict('this issuer is the platform\'s own');
  return config;
}

/**
 * Writes an issuer, and then its place: the place is what makes it count (`placed`), and it is
 * written over the version that was read. So of two issuers added for one kind at the same moment,
 * whatever the order of their steps, one never signs anybody in, and is taken back.
 */
async function write(parts: Parts, scope: TenantScope, input: unknown, actor: ActorRef, permitted: () => Promise<void>, replaces?: string | null): Promise<IssuerConfig> {
  const { deps } = parts;
  const tenantId = tenantIdOf(scope);
  const config = checkForTenant(parts, input);
  const key = keyOf(deps.crypto, config.issuer);
  const entry = await deps.storage.kv.get<JsonObject>(scope, ISSUERS, key);
  const previous = readStored(entry?.value);
  // The configuration the issuer already has: nothing is written and nothing is recorded as a change.
  // (Written again, it could land after a change made meanwhile by the operator, and undo it.)
  if (same(previous, config) && (await counts(deps, scope, entry?.value, key, config)) && (await ownerOf(parts, key)) === tenantId) return config;
  await permitted();
  assertReplaces(deps, previous, replaces);
  const stored: StoredIssuer = { config, updatedAt: iso(deps.clock.now()), updatedBy: actor, placed: true };
  await recordedChange(deps, scope, 'identity.issuer.configured', actor, `issuer:${key}`, factsOf(deps, config), async () => {
    const place = await placeOf(deps, scope, config, key);
    // `conflict` when another tenant has this issuer: the directory holds one tenant per issuer.
    await parts.outside((platformScope) => deps.platform.directory.bind(platformScope, ISSUER_KIND, key, tenantId));
    // Written only over the version this decision was made from: of two changes at once, one is refused.
    const version = await deps.storage.kv.set(scope, ISSUERS, key, stored as unknown as JsonObject, { ifVersion: entry?.version ?? 0 });
    try {
      await deps.storage.kv.set(scope, ISSUER_SLOTS, config.subjectKind, { issuer: key }, { ifVersion: place });
    } catch (error) {
      // The answer may have been lost, not the write: what is there decides.
      const slot = await deps.storage.kv.get<JsonObject>(scope, ISSUER_SLOTS, config.subjectKind).catch(() => undefined);
      if (slot?.value['issuer'] !== key || slot.version !== place + 1) {
        if (entry) await deps.storage.kv.set(scope, ISSUERS, key, entry.value, { ifVersion: version });
        else await deps.storage.kv.delete(scope, ISSUERS, key, { ifVersion: version });
        throw isConflict(error) ? conflict(`this tenant already has an issuer for ${config.subjectKind}`) : error;
      }
    }
    if (previous && previous.subjectKind !== config.subjectKind) await freeSlot(deps, scope, previous.subjectKind, key);
  });
  return config;
}

async function erase(parts: Parts, scope: TenantScope, issuer: string, actor: ActorRef, replaces?: string | null): Promise<boolean> {
  const { deps } = parts;
  const tenantId = tenantIdOf(scope);
  const key = keyOf(deps.crypto, checkedText(issuer, 'issuer', 512));
  const entry = await deps.storage.kv.get<JsonObject>(scope, ISSUERS, key);
  assertReplaces(deps, readStored(entry?.value), replaces);
  if (!entry) {
    // Nothing to remove, but a place left behind by a removal that stopped half way is given back.
    await freeSlots(deps, scope, key);
    return false;
  }
  return recordedChange(deps, scope, 'identity.issuer.removed', actor, `issuer:${key}`, { issuer }, async () => {
    // The tenant's record goes first: from that moment no token of the issuer is accepted.
    // And only the version that was looked at: a change made meanwhile is not removed unseen.
    const removed = await deps.storage.kv.delete(scope, ISSUERS, key, { ifVersion: entry.version });
    await freeSlots(deps, scope, key);
    // The directory says whose the name is now: an entry of another tenant is not touched.
    if ((await ownerOf(parts, key)) === tenantId) await parts.outside((platformScope) => deps.platform.directory.unbind(platformScope, ISSUER_KIND, key));
    return removed;
  });
}

export function createIssuers(deps: IdentityDeps, outside: Outside, roles: Pick<Roles, 'authorize'>, platform: ReadonlyMap<string, IssuerConfig>): IssuerInternals {
  const parts: Parts = { deps, outside, roles, platform };
  const own = async (scope: TenantScope, issuer: string): Promise<IssuerConfig | undefined> => {
    const key = keyOf(deps.crypto, issuer);
    const value = (await deps.storage.kv.get<JsonObject>(scope, ISSUERS, key))?.value;
    const config = readStored(value);
    return config?.issuer === issuer && (await counts(deps, scope, value, key, config)) ? config : undefined;
  };
  return {
    async put(scope, config, by) {
      await roles.authorize(scope, by, 'identity.manage');
      // Whose an issuer name is cannot be told from here, and whoever sets an issuer's keys or its
      // role map can sign in as anyone. So one person alone may change it only as the platform's operator.
      return write(parts, scope, config, actorOf(by), () => roles.authorize(scope, by, 'platform.tenants.manage'));
    },
    async remove(scope, issuer, by) {
      await roles.authorize(scope, by, 'identity.manage');
      return erase(parts, scope, issuer, actorOf(by));
    },
    check: (config) => checkForTenant(parts, config),
    digest: async (scope, issuer) => configDigest(deps, await own(scope, issuer)),
    write: (scope, config, actor, replaces) => write(parts, scope, config, actor, async () => undefined, replaces),
    erase: (scope, issuer, actor, replaces) => erase(parts, scope, issuer, actor, replaces),
    list: (scope) => listStored(deps, scope),
    async locate(issuer) {
      const ofPlatform = platform.get(issuer);
      if (ofPlatform) return { config: ofPlatform, platform: true };
      const tenantId = await outside((platformScope) => deps.platform.directory.resolve(platformScope, ISSUER_KIND, keyOf(deps.crypto, issuer)));
      const config = tenantId === undefined ? undefined : await own(tenantScope(tenantId), issuer);
      return config && tenantId !== undefined ? { config, tenantId, platform: false } : undefined;
    },
    async within(scope, issuer) {
      const ofPlatform = platform.get(issuer);
      if (ofPlatform) return { config: ofPlatform, platform: true };
      const config = await own(scope, issuer);
      return config ? { config, tenantId: tenantIdOf(scope), platform: false } : undefined;
    },
  };
}
