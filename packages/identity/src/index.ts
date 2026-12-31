/**
 * Identity: which tenant a request is for, who is calling, and what they may do.
 * `createIdentity` gives the kernel's `IdentityPort` and the administration around it: API keys,
 * token issuers, host names, role assignments, agent identities and token exchange settings.
 */
import { bindTenantContext, type Clock, type CryptoRegistry, type IdentityPort, type InboundCredential, type MacKey, type Principal, type TenantHint, type TenantScope } from '@ameen/kernel';
import { createAgents, type Agents } from './agents.js';
import { createApiKeys, type ApiKeys } from './api-keys.js';
import { authenticate, createAccess, type Access, type AuthenticateOptions, type Context } from './authenticate.js';
import { createIdentityChanges, type HostProof, type IdentityChanges } from './changes.js';
import { createOutside, type IdentityDeps } from './common.js';
import { createRecorderLines, type Wait } from './recorder.js';
import { createExchanges, type Exchanges, type TokenExchangePort } from './exchange.js';
import { createHosts, type Hosts } from './hosts.js';
import { checkPlatformIssuers, createIssuers, type Issuers } from './issuers.js';
import type { IssuerConfig } from './issuer-config.js';
import { createKeySource, type KeySetFetcher, type KeySourceOptions } from './jwks.js';
import { resolveTenant } from './resolve.js';
import { createRoles, type Roles } from './roles.js';

export interface IdentityOptions extends Pick<IdentityDeps, 'storage' | 'platform' | 'ledger'> {
  readonly clock: Clock;
  readonly crypto: CryptoRegistry;
  /** Fetches the key sets of issuers configured with `jwksUri`. Without one, such issuers have no keys and their tokens are refused. */
  readonly keySetFetcher?: KeySetFetcher;
  readonly keyCache?: Pick<KeySourceOptions, 'freshMs' | 'minRefreshMs' | 'maxStaleMs' | 'maxSets' | 'fetchTimeoutMs' | 'wait'>;
  /** The timer behind the limits on writing refusal records. Defaults to a timer of the runtime that does not keep the process alive. */
  readonly wait?: Wait;
  /** Host names the platform itself is served at. No tenant can be bound to one; an entry that starts with a dot reserves every name under it. */
  readonly reservedHosts?: readonly string[];
  /** Issuers of the platform operator's own staff and services, as issuer configurations. */
  readonly platformIssuers?: readonly unknown[];
  /** Server-side keys mixed into API key hashes, newest first. */
  readonly apiKeyPeppers?: readonly MacKey[];
  /** Reads the DNS to see that a name is a tenant's own. Without one, only the operator's people bind names. */
  readonly hostProof?: HostProof;
  /** The token exchangers a tenant's exchange settings may name. None: no delegated credentials. */
  readonly exchangers?: Readonly<Record<string, TokenExchangePort>>;
}

export interface Identity extends IdentityPort {
  authenticate(scope: TenantScope, credential: InboundCredential, options?: AuthenticateOptions): Promise<Principal>;
  readonly apiKeys: ApiKeys;
  readonly issuers: Issuers;
  readonly hosts: Hosts;
  readonly roles: Pick<Roles, 'assign' | 'assignment' | 'list'>;
  readonly agents: Agents;
  readonly exchanges: Pick<Exchanges, 'configure' | 'remove' | 'list'>;
  readonly access: Access;
  /** Issuers and host names as changes that need a second person. */
  readonly changes: IdentityChanges;
  /** The issuers whose staff can sign in to the console of a tenant, or to the platform's own (`undefined`). */
  signInIssuers(scope: TenantScope | undefined): Promise<readonly IssuerConfig[]>;
  /** The issuers whose customers can sign in with a browser, for a channel that has no sign-in of its own. */
  customerSignInIssuers(scope: TenantScope): Promise<readonly IssuerConfig[]>;
  /**
   * Resolves when the records of refused requests handed over so far are written. Such records are
   * written after the answer; call this before shutting down, and in tests before reading the ledger.
   */
  settled(limitMs?: number): Promise<boolean>;
  /** Records of refused requests that were dropped because too many were waiting to be written. The ledger is told with one `identity.records.dropped` entry when there is room. */
  droppedRecords(): number;
  /** Records of refused requests whose write failed or did not end in time. */
  failedRecords(): number;
}

/**
 * Puts the identity module together. Call it where the server is composed, outside any tenant's
 * flow: what it does for the platform as a whole (the directory, the registry, fetching key sets)
 * runs in the context of this moment.
 */
export function createIdentity(options: IdentityOptions): Identity {
  const deps: IdentityDeps = { storage: options.storage, platform: options.platform, ledger: options.ledger, clock: options.clock, crypto: options.crypto };
  const outside = createOutside();
  const platformIssuers = checkPlatformIssuers(options.platformIssuers ?? []);
  // The roles a sign-in could bring: every role the role map of an issuer for that kind of subject names. Platform staff sign in through the platform's issuers.
  const roles = createRoles(deps, async (scope, subject) => {
    const configs = subject.id.startsWith('platform:') ? [...platformIssuers.values()] : await issuers.list(scope);
    return configs.filter((config) => config.subjectKind === subject.kind).flatMap((config) => Object.values(config.roleMap ?? {}));
  });
  const recorder = createRecorderLines({
    clock: options.clock,
    ...(options.wait ? { wait: options.wait } : {}),
    write: (scope, entry) => (scope === undefined ? outside((platform) => deps.ledger.appendPlatform(platform, entry)) : deps.ledger.append(scope, entry)),
  });
  const keys = createApiKeys(deps, roles, options.apiKeyPeppers ? { peppers: options.apiKeyPeppers } : {});
  const issuers = createIssuers(deps, outside, roles, platformIssuers);
  const hosts = createHosts(deps, outside, roles, options.reservedHosts);
  const exchanges = createExchanges(deps, roles, options.exchangers);
  const keySource = createKeySource({ clock: options.clock, ...(options.keySetFetcher ? { fetcher: options.keySetFetcher } : {}), ...options.keyCache });
  const context: Context = { deps, outside, keys, issuers, hosts, roles, recorder, tokens: { keys: keySource, clock: options.clock, crypto: options.crypto } };
  return {
    resolveTenant: bindTenantContext((hint: TenantHint) => resolveTenant(context, hint)),
    authenticate: (scope, credential, authenticateOptions) => authenticate(context, scope, credential, authenticateOptions),
    authorize: (scope, principal, permission) => roles.authorize(scope, principal, permission),
    exchangeCustomerToken: (scope, principal, audience) => exchanges.exchange(scope, principal, audience),
    apiKeys: { issue: keys.issue, revoke: keys.revoke, rotate: keys.rotate, list: keys.list, get: keys.get },
    issuers: { put: issuers.put, remove: issuers.remove, list: issuers.list },
    hosts: { bind: hosts.bind, unbind: hosts.unbind, list: hosts.list },
    roles: { assign: roles.assign, assignment: roles.assignment, list: roles.list },
    agents: createAgents(deps, roles),
    exchanges: { configure: exchanges.configure, remove: exchanges.remove, list: exchanges.list },
    access: createAccess(deps, roles),
    changes: createIdentityChanges(deps, issuers, hosts, options.hostProof),
    signInIssuers: async (scope) => [...(scope === undefined ? [] : await issuers.list(scope)), ...platformIssuers.values()].filter(({ signIn, subjectKind }) => signIn !== undefined && subjectKind === 'staff'),
    customerSignInIssuers: async (scope) => (await issuers.list(scope)).filter(({ signIn, subjectKind }) => signIn !== undefined && subjectKind === 'customer'),
    settled: (limitMs) => recorder.settled(limitMs),
    droppedRecords: () => recorder.dropped(),
    failedRecords: () => recorder.failed(),
  };
}

export { parseApiKey, KEY_PREFIX, type ApiKeyInfo, type ApiKeys, type IssuedApiKey, type IssueInput } from './api-keys.js';
export type { Access, AccessSettings, AuthenticateOptions } from './authenticate.js';
export type { AgentIdentity, Agents } from './agents.js';
export { HOST_ASSIGN, HOST_CHANGE, ISSUER_CHANGE, type HostChallenge, type HostProof, type IdentityChangeKind, type IdentityChanges } from './changes.js';
export type { ExchangeSetting, Exchanges, TokenExchangePort, TokenExchangeRequest } from './exchange.js';
export type { Stored } from './common.js';
export { normaliseHost, type Hosts } from './hosts.js';
export { checkIssuerConfig, SUBJECT_KINDS, type IssuerConfig, type IssuerSignIn, type SubjectKind } from './issuer-config.js';
export type { Issuers } from './issuers.js';
export { createRecorderLines, type Recorder, type RecorderLinesOptions, type Wait } from './recorder.js';
export { createFetchKeySetFetcher, createKeySource, type KeySetFetcher, type KeySource, type KeySourceOptions } from './jwks.js';
export { decodeToken, MAX_TOKEN_CHARS } from './jwt.js';
export { PERMISSIONS, ROLES, isPermission, permissionsOf, scopeAllows, type Permission, type RoleAssignment, type RoleDef, type Roles } from './roles.js';
export { verifyToken, type VerifiedToken } from './verify-token.js';
