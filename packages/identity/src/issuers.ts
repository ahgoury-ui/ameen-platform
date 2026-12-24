/**
 * The token issuers a tenant accepts, and the ones the platform itself accepts. A tenant's issuer
 * is stored under the tenant and entered in the directory, so that a token can be traced from its
 * `iss` to the one tenant that configured it. An issuer belongs to at most one tenant.
 */
import { tenantIdOf, tenantScope, type ActorRef, type JsonObject, type Principal, type TenantId, type TenantScope } from '@ameen/kernel';
import { checkedText, conflict, invalid, iso, keyOf, recordedChange, type IdentityDeps, type Outside } from './common.js';
import { checkIssuerConfig, type IssuerConfig } from './issuer-config.js';
import { actorOf, checkRoleNames, type Roles } from './roles.js';

export const ISSUERS = 'identity.issuers';
/** One entry per kind of subject, naming the issuer that signs it in. Written only if absent, so two issuers cannot take one kind at the same moment. */
export const ISSUER_SLOTS = 'identity.issuer-slots';
/** An issuer may map up to this many of its own role names. */
const MAX_ROLE_MAP = 64;
export const ISSUER_KIND = 'oidc-issuer';

export interface StoredIssuer {
  readonly config: IssuerConfig;
  readonly updatedAt: string;
  readonly updatedBy: ActorRef;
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
   * subject. Needs `identity.manage`; an issuer name the tenant does not hold yet is entered by
   * the platform's operator (`platform.tenants.manage`), because nothing here can tell whose it is.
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

async function listStored(deps: IdentityDeps, scope: TenantScope): Promise<IssuerConfig[]> {
  const page = await deps.storage.kv.list(scope, ISSUERS, { limit: 100 });
  return page.items.flatMap((entry) => readStored(entry.value) ?? []);
}

interface Parts {
  readonly deps: IdentityDeps;
  readonly outside: Outside;
  readonly roles: Pick<Roles, 'authorize'>;
  readonly platform: ReadonlyMap<string, IssuerConfig>;
}

const ownerOf = (parts: Parts, key: string): Promise<TenantId | undefined> => parts.outside((platformScope) => parts.deps.platform.directory.resolve(platformScope, ISSUER_KIND, key));

/**
 * Takes the tenant's one place for a kind of subject, so that a subject id means one person: two
 * issuers cannot both say who "1234" is. The place is written only if it is free, which holds
 * also when two issuers are added at the same moment.
 */
async function takeSlot(deps: IdentityDeps, scope: TenantScope, config: IssuerConfig, key: string): Promise<void> {
  const taken = `this tenant already has an issuer for ${config.subjectKind}`;
  // Issuers stored before there were places are still seen.
  if ((await listStored(deps, scope)).some((other) => other.issuer !== config.issuer && other.subjectKind === config.subjectKind)) throw conflict(taken);
  const slot = (await deps.storage.kv.get<JsonObject>(scope, ISSUER_SLOTS, config.subjectKind))?.value;
  if (slot !== undefined && slot['issuer'] !== key) throw conflict(taken);
  if (slot === undefined) {
    await deps.storage.kv.set(scope, ISSUER_SLOTS, config.subjectKind, { issuer: key }, { ifVersion: 0 }).catch(() => {
      throw conflict(taken);
    });
  }
}

async function freeSlot(deps: IdentityDeps, scope: TenantScope, subjectKind: string, key: string): Promise<void> {
  const slot = await deps.storage.kv.get<JsonObject>(scope, ISSUER_SLOTS, subjectKind);
  if (slot?.value['issuer'] === key) await deps.storage.kv.delete(scope, ISSUER_SLOTS, subjectKind, { ifVersion: slot.version });
}

async function put(parts: Parts, scope: TenantScope, input: unknown, by: Principal): Promise<IssuerConfig> {
  const { deps } = parts;
  const tenantId = tenantIdOf(scope);
  await parts.roles.authorize(scope, by, 'identity.manage');
  const config = checkIssuerConfig(input);
  // A tenant maps to its own roles only: no token of a tenant's issuer carries a platform role.
  checkRoleNames(Object.values(config.roleMap ?? {}), 'tenant', MAX_ROLE_MAP);
  if (parts.platform.has(config.issuer)) throw conflict('this issuer is the platform\'s own');
  const key = keyOf(deps.crypto, config.issuer);
  // Whose an issuer name is cannot be told from here, and the first to enter it would hold it.
  // So a name the tenant does not hold yet is entered by the platform's operator.
  if ((await ownerOf(parts, key)) !== tenantId) await parts.roles.authorize(scope, by, 'platform.tenants.manage');
  const actor = actorOf(by);
  const previous = readStored((await deps.storage.kv.get<JsonObject>(scope, ISSUERS, key))?.value);
  const stored: StoredIssuer = { config, updatedAt: iso(deps.clock.now()), updatedBy: actor };
  const facts = { issuer: config.issuer, subjectKind: config.subjectKind, algorithms: [...config.algorithms], audiences: [...config.audiences], keys: config.jwksUri ?? 'inline' };
  await recordedChange(deps, scope, 'identity.issuer.configured', actor, `issuer:${key}`, facts, async () => {
    await takeSlot(deps, scope, config, key);
    // `conflict` when another tenant has this issuer: the directory holds one tenant per issuer.
    await parts.outside((platformScope) => deps.platform.directory.bind(platformScope, ISSUER_KIND, key, tenantId));
    await deps.storage.kv.set(scope, ISSUERS, key, stored as unknown as JsonObject);
    if (previous && previous.subjectKind !== config.subjectKind) await freeSlot(deps, scope, previous.subjectKind, key);
  });
  return config;
}

async function remove(parts: Parts, scope: TenantScope, issuer: string, by: Principal): Promise<boolean> {
  const { deps } = parts;
  const tenantId = tenantIdOf(scope);
  await parts.roles.authorize(scope, by, 'identity.manage');
  const key = keyOf(deps.crypto, checkedText(issuer, 'issuer', 512));
  const entry = await deps.storage.kv.get<JsonObject>(scope, ISSUERS, key);
  if (!entry) return false;
  return recordedChange(deps, scope, 'identity.issuer.removed', actorOf(by), `issuer:${key}`, { issuer }, async () => {
    // The tenant's record goes first: from that moment no token of the issuer is accepted.
    const removed = await deps.storage.kv.delete(scope, ISSUERS, key);
    const kind = readStored(entry.value)?.subjectKind;
    if (kind !== undefined) await freeSlot(deps, scope, kind, key);
    // The directory says whose the name is now: an entry of another tenant is not touched.
    if ((await ownerOf(parts, key)) === tenantId) await parts.outside((platformScope) => deps.platform.directory.unbind(platformScope, ISSUER_KIND, key));
    return removed;
  });
}

export function createIssuers(deps: IdentityDeps, outside: Outside, roles: Pick<Roles, 'authorize'>, platform: ReadonlyMap<string, IssuerConfig>): IssuerInternals {
  const parts: Parts = { deps, outside, roles, platform };
  const own = async (scope: TenantScope, issuer: string): Promise<IssuerConfig | undefined> => {
    const config = readStored((await deps.storage.kv.get<JsonObject>(scope, ISSUERS, keyOf(deps.crypto, issuer)))?.value);
    return config?.issuer === issuer ? config : undefined;
  };
  return {
    put: (scope, config, by) => put(parts, scope, config, by),
    remove: (scope, issuer, by) => remove(parts, scope, issuer, by),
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
