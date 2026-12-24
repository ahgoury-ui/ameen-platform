/**
 * Identity: which tenant a request is for, who is calling, and what they may do.
 * `createIdentity` gives the kernel's `IdentityPort` and the administration around it: API keys,
 * token issuers, host names, role assignments, agent identities and token exchange settings.
 */
import { bindTenantContext, type Clock, type CryptoRegistry, type IdentityPort, type MacKey, type TenantHint } from '@ameen/kernel';
import { createAgents, type Agents } from './agents.js';
import { createApiKeys, type ApiKeys } from './api-keys.js';
import { authenticate, createAccess, type Access, type Context } from './authenticate.js';
import { createOutside, type IdentityDeps } from './common.js';
import { createExchanges, type Exchanges, type TokenExchangePort } from './exchange.js';
import { createHosts, type Hosts } from './hosts.js';
import { checkPlatformIssuers, createIssuers, type Issuers } from './issuers.js';
import { createKeySource, type KeySetFetcher, type KeySourceOptions } from './jwks.js';
import { resolveTenant } from './resolve.js';
import { createRoles, type Roles } from './roles.js';

export interface IdentityOptions extends Pick<IdentityDeps, 'storage' | 'platform' | 'ledger'> {
  readonly clock: Clock;
  readonly crypto: CryptoRegistry;
  /** Fetches the key sets of issuers configured with `jwksUri`. Without one, such issuers have no keys and their tokens are refused. */
  readonly keySetFetcher?: KeySetFetcher;
  readonly keyCache?: Pick<KeySourceOptions, 'freshMs' | 'minRefreshMs' | 'maxStaleMs' | 'maxSets'>;
  /** Issuers of the platform operator's own staff and services, as issuer configurations. */
  readonly platformIssuers?: readonly unknown[];
  /** Server-side keys mixed into API key hashes, newest first. */
  readonly apiKeyPeppers?: readonly MacKey[];
  /** The token exchangers a tenant's exchange settings may name. None: no delegated credentials. */
  readonly exchangers?: Readonly<Record<string, TokenExchangePort>>;
}

export interface Identity extends IdentityPort {
  readonly apiKeys: ApiKeys;
  readonly issuers: Issuers;
  readonly hosts: Hosts;
  readonly roles: Pick<Roles, 'assign' | 'assignment'>;
  readonly agents: Agents;
  readonly exchanges: Pick<Exchanges, 'configure' | 'remove'>;
  readonly access: Access;
}

/**
 * Puts the identity module together. Call it where the server is composed, outside any tenant's
 * flow: what it does for the platform as a whole (the directory, the registry, fetching key sets)
 * runs in the context of this moment.
 */
export function createIdentity(options: IdentityOptions): Identity {
  const deps: IdentityDeps = { storage: options.storage, platform: options.platform, ledger: options.ledger, clock: options.clock, crypto: options.crypto };
  const outside = createOutside();
  const keys = createApiKeys(deps, options.apiKeyPeppers ? { peppers: options.apiKeyPeppers } : {});
  const issuers = createIssuers(deps, outside, checkPlatformIssuers(options.platformIssuers ?? []));
  const hosts = createHosts(deps, outside);
  const roles = createRoles(deps);
  const exchanges = createExchanges(deps, options.exchangers);
  const keySource = createKeySource({ clock: options.clock, ...(options.keySetFetcher ? { fetcher: options.keySetFetcher } : {}), ...options.keyCache });
  const context: Context = { deps, outside, keys, issuers, hosts, roles, tokens: { keys: keySource, clock: options.clock, crypto: options.crypto } };
  return {
    resolveTenant: bindTenantContext((hint: TenantHint) => resolveTenant(context, hint)),
    authenticate: (scope, credential) => authenticate(context, scope, credential),
    authorize: (scope, principal, permission) => roles.authorize(scope, principal, permission),
    exchangeCustomerToken: (scope, principal, audience) => exchanges.exchange(scope, principal, audience),
    apiKeys: { issue: keys.issue, revoke: keys.revoke, rotate: keys.rotate, list: keys.list, get: keys.get },
    issuers: { put: issuers.put, remove: issuers.remove, list: issuers.list },
    hosts: { bind: hosts.bind, unbind: hosts.unbind, list: hosts.list },
    roles: { assign: roles.assign, assignment: roles.assignment },
    agents: createAgents(deps),
    exchanges: { configure: exchanges.configure, remove: exchanges.remove },
    access: createAccess(deps),
  };
}

export { parseApiKey, KEY_PREFIX, type ApiKeyInfo, type ApiKeys, type IssuedApiKey, type IssueInput } from './api-keys.js';
export type { Access, AccessSettings } from './authenticate.js';
export type { AgentIdentity, Agents } from './agents.js';
export type { ExchangeSetting, Exchanges, TokenExchangePort, TokenExchangeRequest } from './exchange.js';
export { normaliseHost, type Hosts } from './hosts.js';
export { checkIssuerConfig, SUBJECT_KINDS, type IssuerConfig, type SubjectKind } from './issuer-config.js';
export type { Issuers } from './issuers.js';
export { createFetchKeySetFetcher, createKeySource, type KeySetFetcher, type KeySource, type KeySourceOptions } from './jwks.js';
export { decodeToken, MAX_TOKEN_CHARS } from './jwt.js';
export { PERMISSIONS, ROLES, isPermission, permissionsOf, scopeAllows, type Permission, type RoleAssignment, type RoleDef, type Roles } from './roles.js';
export { verifyToken, type VerifiedToken } from './verify-token.js';
