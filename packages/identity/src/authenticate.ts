/**
 * From a credential to a principal, inside a tenant that is already known. An API key becomes a
 * service, a token becomes whoever its issuer signs in, and no credential becomes an anonymous
 * customer only where the tenant has said so. Every refusal is recorded in the tenant's ledger.
 */
import { isPlatformError, isTenantId, tenantIdOf, type AuthLevel, type InboundCredential, type JsonObject, type Principal, type SecretValue, type TenantId, type TenantScope, type WriteCondition } from '@ameen/kernel';
import type { ApiKeyInternals } from './api-keys.js';
import { forbidden, invalid, iso, reasonOf, recordedChange, recordRefusal, unauthenticated, writeOver, type IdentityDeps, type Outside, type Stored } from './common.js';
import type { Recorder } from './recorder.js';
import type { HostInternals } from './hosts.js';
import type { IssuerConfig } from './issuer-config.js';
import type { IssuerInternals, LocatedIssuer } from './issuers.js';
import { unverifiedIssuer } from './jwt.js';
import { actorOf, isScope, knownRoles, type Roles } from './roles.js';
import { verifyToken, type TokenVerifierDeps, type VerifiedToken } from './verify-token.js';

export interface Context {
  readonly deps: IdentityDeps;
  readonly outside: Outside;
  readonly keys: ApiKeyInternals;
  readonly issuers: IssuerInternals;
  readonly hosts: HostInternals;
  readonly roles: Roles;
  readonly tokens: TokenVerifierDeps;
  readonly recorder: Recorder;
}

export const SETTINGS = 'identity.settings';
const ACCESS = 'access';
/** Ids a tenant's issuer may not hand out: they are how the platform names its own staff, its API keys and the customer who is nobody. */
const RESERVED_PREFIXES = ['platform:', 'api-key:'];
const ANONYMOUS = 'anonymous';

export interface AccessSettings {
  /** Whether a request with no credential is served as an anonymous customer. Default: it is refused. */
  readonly anonymousCustomers: boolean;
}

export interface Access {
  /** Needs `tenant.manage`. */
  set(scope: TenantScope, settings: AccessSettings, by: Principal, over?: WriteCondition): Promise<AccessSettings>;
  get(scope: TenantScope): Promise<AccessSettings>;
  /** With the version to name when it is replaced; 0 when nothing was ever set. */
  read(scope: TenantScope): Promise<Stored<AccessSettings>>;
}

export function createAccess(deps: IdentityDeps, roles: Pick<Roles, 'authorize'>): Access {
  const read = async (scope: TenantScope): Promise<Stored<AccessSettings>> => {
    const stored = await deps.storage.kv.get<JsonObject>(scope, SETTINGS, ACCESS);
    return { anonymousCustomers: stored?.value['anonymousCustomers'] === true, version: stored?.version ?? 0 };
  };
  return {
    read,
    async set(scope, settings, by, over = {}) {
      await roles.authorize(scope, by, 'tenant.manage');
      if (typeof settings?.anonymousCustomers !== 'boolean') throw invalid('anonymousCustomers must be true or false');
      const value = { anonymousCustomers: settings.anonymousCustomers };
      const condition = await writeOver(deps, scope, SETTINGS, ACCESS, over);
      await recordedChange(deps, scope, 'identity.access.configured', actorOf(by), 'settings:access', value, () => deps.storage.kv.set(scope, SETTINGS, ACCESS, value, condition));
      return value;
    },
    get: async (scope) => ({ anonymousCustomers: (await read(scope)).anonymousCustomers }),
  };
}

export const isSecret = (value: unknown): value is SecretValue => typeof (value as SecretValue | undefined)?.reveal === 'function';

/**
 * The tenant a verified token is for. A tenant's own issuer speaks for that tenant only, and a
 * token of it that names another is refused. A platform issuer names the tenant in a claim, or
 * names none.
 */
export function tenantOfToken(located: LocatedIssuer, verified: VerifiedToken): TenantId | undefined {
  const name = located.config.tenantClaim;
  const claimed = name === undefined ? undefined : verified.claims[name];
  if (located.platform) {
    if (claimed === undefined) return undefined;
    if (!isTenantId(claimed)) throw unauthenticated('tenant_claim_invalid', 'the token does not name a tenant properly');
    return claimed;
  }
  if (claimed !== undefined && claimed !== located.tenantId) throw unauthenticated('tenant_claim_mismatch', 'the token is for another tenant');
  return located.tenantId;
}

function names(value: unknown): string[] {
  const list = typeof value === 'string' ? value.split(' ') : Array.isArray(value) ? value : [];
  return list.filter((item): item is string => typeof item === 'string' && item.length > 0).slice(0, 64);
}

/** The platform roles a token brings: only names the issuer's configuration maps, only roles that exist at this level. */
function rolesFromToken(config: IssuerConfig, claims: Readonly<Record<string, unknown>>, level: 'tenant' | 'platform'): string[] {
  const map = config.roleMap;
  if (config.roleClaim === undefined || map === undefined) return [];
  const mapped = names(claims[config.roleClaim]).flatMap((name) => (Object.hasOwn(map, name) ? [map[name] as string] : []));
  return knownRoles(mapped, level);
}

/** The labels of documents a token brings: only names the issuer's configuration maps. */
function labelsFromToken({ labelClaim, labelMap }: IssuerConfig, claims: Readonly<Record<string, unknown>>): readonly string[] {
  if (labelClaim === undefined || labelMap === undefined) return [];
  return [...new Set(names(claims[labelClaim]).flatMap((name) => (Object.hasOwn(labelMap, name) ? [labelMap[name] as string] : [])))].sort();
}

async function principalOfToken(context: Context, scope: TenantScope, located: LocatedIssuer, verified: VerifiedToken, token: SecretValue): Promise<Principal> {
  const { config } = located;
  const kind = config.subjectKind;
  if (!located.platform && (verified.subject === ANONYMOUS || RESERVED_PREFIXES.some((prefix) => verified.subject.startsWith(prefix)))) throw unauthenticated('subject_reserved', 'the token names a subject only the platform may name');
  const id = located.platform ? `platform:${verified.subject}` : verified.subject;
  let roles = kind === 'customer' ? [] : rolesFromToken(config, verified.claims, located.platform ? 'platform' : 'tenant');
  if (!located.platform && (kind === 'staff' || kind === 'service')) {
    const assignment = await context.roles.assignment(scope, { kind, id });
    if (assignment?.status === 'disabled') throw forbidden('subject_disabled', 'this sign-in has been disabled for this tenant');
    roles = [...new Set([...roles, ...knownRoles(assignment?.roles ?? [], 'tenant')])];
  }
  const acr = verified.claims['acr'];
  const steppedUp = typeof acr === 'string' && (config.stepUpAcr ?? []).includes(acr);
  const authLevel: AuthLevel = steppedUp ? 'step_up' : (config.authLevel ?? 'authenticated');
  const scopes = kind === 'service' || kind === 'external_agent' ? [...new Set(names(verified.claims[config.scopeClaim ?? 'scope']).filter(isScope))] : [];
  const accessLabels = labelsFromToken(config, verified.claims);
  return Object.freeze({
    kind,
    id,
    tenantId: tenantIdOf(scope),
    authLevel,
    roles: Object.freeze(roles),
    scopes: Object.freeze(scopes),
    ...(accessLabels.length === 0 ? {} : { accessLabels: Object.freeze(accessLabels) }),
    authenticatedAt: iso(context.deps.clock.now()),
    expiresAt: iso(verified.expiresAt),
    // Kept only where it can be exchanged: for the person a downstream call would run as.
    ...(kind === 'customer' || kind === 'external_agent' ? { subjectToken: token } : {}),
  });
}

async function withToken(context: Context, scope: TenantScope, token: SecretValue): Promise<Principal> {
  if (!isSecret(token)) throw unauthenticated('credential_unreadable');
  const text = token.reveal();
  const located = await context.issuers.within(scope, unverifiedIssuer(text));
  if (!located) throw unauthenticated('issuer_unknown', 'this tenant does not accept tokens of that issuer');
  const verified = await verifyToken(context.tokens, located.config, text);
  // The token must be for this tenant and say so. A token of the platform's own issuer that names no
  // tenant is for no tenant: staff of the platform act in a tenant only with a token issued for it.
  const named = tenantOfToken(located, verified);
  if (named === undefined) throw unauthenticated('tenant_not_named', 'the token names no tenant');
  if (named !== tenantIdOf(scope)) throw unauthenticated('tenant_claim_mismatch', 'the token is for another tenant');
  return principalOfToken(context, scope, located, verified, token);
}

async function withKey(context: Context, scope: TenantScope, key: SecretValue): Promise<Principal> {
  if (!isSecret(key)) throw unauthenticated('credential_unreadable');
  const tenantId = tenantIdOf(scope);
  const result = await context.keys.check(key, () => scope);
  if (result.parsed && result.parsed.tenantId !== tenantId) throw unauthenticated('key_of_other_tenant', 'the key is for another tenant');
  if (!result.ok || !result.record) throw unauthenticated(result.reason ?? 'key_unknown', 'the API key was not accepted');
  const { record } = result;
  const { responsible } = record;
  // A key answers for someone. When that someone has been shut out of the tenant, so are their keys.
  // The same holds for whoever issued it, when that is a service nobody answers for: disabling the service stops its keys.
  // And for whoever issued the key it was issued with, and so on back to the first.
  for (const who of await context.keys.behind(scope, record)) {
    if ((await context.roles.assignment(scope, who))?.status === 'disabled') throw forbidden('issuer_disabled', 'whoever is behind this key has been disabled for this tenant');
  }
  await context.keys.touch(scope, record.id);
  return Object.freeze({
    kind: 'service',
    id: `api-key:${record.id}`,
    tenantId,
    authLevel: 'authenticated',
    roles: Object.freeze(knownRoles(record.roles, 'tenant')),
    scopes: Object.freeze([...record.scopes]),
    authenticatedAt: iso(context.deps.clock.now()),
    ...(record.expiresAt === undefined ? {} : { expiresAt: record.expiresAt }),
    ...(responsible === undefined ? {} : { responsible: Object.freeze({ kind: responsible.kind, id: responsible.id }) }),
  });
}

async function anonymous(context: Context, scope: TenantScope): Promise<Principal> {
  const stored = (await context.deps.storage.kv.get<JsonObject>(scope, SETTINGS, ACCESS))?.value;
  if (stored?.['anonymousCustomers'] !== true) throw unauthenticated('no_credential', 'a credential is required');
  return Object.freeze({ kind: 'customer', id: ANONYMOUS, tenantId: tenantIdOf(scope), authLevel: 'anonymous', roles: Object.freeze([]), scopes: Object.freeze([]), authenticatedAt: iso(context.deps.clock.now()) });
}

export interface AuthenticateOptions {
  /** Writes no record of a refusal: for a caller that limits failures and has recorded that the limit was reached. */
  readonly unrecorded?: boolean;
}

export async function authenticate(context: Context, scope: TenantScope, credential: InboundCredential, options: AuthenticateOptions = {}): Promise<Principal> {
  tenantIdOf(scope);
  const kind = credential?.kind;
  try {
    if (kind === 'api_key') return await withKey(context, scope, credential.key);
    if (kind === 'bearer') return await withToken(context, scope, credential.token);
    if (kind === 'none') return await anonymous(context, scope);
    throw unauthenticated('credential_unreadable');
  } catch (error) {
    const refusal = isPlatformError(error) ? error : unauthenticated('credential_unreadable', undefined, error);
    if (options.unrecorded !== true) await recordRefusal(context.deps, scope, 'identity.authentication.refused', `credential:${typeof kind === 'string' ? kind.slice(0, 16) : 'unknown'}`, { reason: reasonOf(refusal), code: refusal.code });
    throw refusal;
  }
}
