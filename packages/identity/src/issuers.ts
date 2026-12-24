/**
 * The token issuers a tenant accepts, and the ones the platform itself accepts. A tenant's issuer
 * is stored under the tenant and entered in the directory, so that a token can be traced from its
 * `iss` to the one tenant that configured it. An issuer belongs to at most one tenant.
 */
import { tenantIdOf, tenantScope, type ActorRef, type JsonObject, type TenantId, type TenantScope } from '@ameen/kernel';
import { checkedText, conflict, invalid, iso, keyOf, recordedChange, type IdentityDeps, type Outside } from './common.js';
import { checkIssuerConfig, type IssuerConfig } from './issuer-config.js';
import { checkRoleNames } from './roles.js';

export const ISSUERS = 'identity.issuers';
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
  /** Adds an issuer to the scope's tenant, or replaces its configuration. One issuer per kind of subject. */
  put(scope: TenantScope, config: unknown, actor: ActorRef): Promise<IssuerConfig>;
  remove(scope: TenantScope, issuer: string, actor: ActorRef): Promise<boolean>;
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
    checkRoleNames(Object.values(config.roleMap ?? {}), 'platform');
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

async function put(deps: IdentityDeps, outside: Outside, platform: ReadonlyMap<string, IssuerConfig>, scope: TenantScope, input: unknown, actor: ActorRef): Promise<IssuerConfig> {
  const tenantId = tenantIdOf(scope);
  const config = checkIssuerConfig(input);
  // A tenant maps to its own roles only: no token of a tenant's issuer carries a platform role.
  checkRoleNames(Object.values(config.roleMap ?? {}), 'tenant');
  if (platform.has(config.issuer)) throw conflict('this issuer is the platform\'s own');
  const others = (await listStored(deps, scope)).filter((other) => other.issuer !== config.issuer);
  // One issuer per kind of subject, so that a subject id means one person: two issuers cannot both say who "1234" is.
  if (others.some((other) => other.subjectKind === config.subjectKind)) throw conflict(`this tenant already has an issuer for ${config.subjectKind}`);
  const key = keyOf(deps.crypto, config.issuer);
  const stored: StoredIssuer = { config, updatedAt: iso(deps.clock.now()), updatedBy: actor };
  const facts = { issuer: config.issuer, subjectKind: config.subjectKind, algorithms: [...config.algorithms], audiences: [...config.audiences], keys: config.jwksUri ?? 'inline' };
  await recordedChange(deps, scope, 'identity.issuer.configured', actor, `issuer:${key}`, facts, async () => {
    // `conflict` when another tenant has this issuer: the directory holds one tenant per issuer.
    await outside((platformScope) => deps.platform.directory.bind(platformScope, ISSUER_KIND, key, tenantId));
    await deps.storage.kv.set(scope, ISSUERS, key, stored as unknown as JsonObject);
  });
  return config;
}

async function remove(deps: IdentityDeps, outside: Outside, scope: TenantScope, issuer: string, actor: ActorRef): Promise<boolean> {
  const key = keyOf(deps.crypto, checkedText(issuer, 'issuer', 512));
  if (!(await deps.storage.kv.get(scope, ISSUERS, key))) return false;
  return recordedChange(deps, scope, 'identity.issuer.removed', actor, `issuer:${key}`, { issuer }, async () => {
    // The tenant's record goes first: from that moment no token of the issuer is accepted.
    const removed = await deps.storage.kv.delete(scope, ISSUERS, key);
    await outside((platformScope) => deps.platform.directory.unbind(platformScope, ISSUER_KIND, key));
    return removed;
  });
}

export function createIssuers(deps: IdentityDeps, outside: Outside, platform: ReadonlyMap<string, IssuerConfig>): IssuerInternals {
  const own = async (scope: TenantScope, issuer: string): Promise<IssuerConfig | undefined> => {
    const config = readStored((await deps.storage.kv.get<JsonObject>(scope, ISSUERS, keyOf(deps.crypto, issuer)))?.value);
    return config?.issuer === issuer ? config : undefined;
  };
  return {
    put: (scope, config, actor) => put(deps, outside, platform, scope, config, actor),
    remove: (scope, issuer, actor) => remove(deps, outside, scope, issuer, actor),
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
