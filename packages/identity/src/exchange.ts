/**
 * Customer token exchange: the customer's own token is exchanged for a short-lived credential that
 * one downstream system accepts, so that the call runs as the customer. This package defines the
 * port and decides when an exchange may happen; talking to the tenant's token service is an
 * adapter's work. With nothing configured for an audience, there is no credential.
 */
import { ErrorCodes, PlatformError, canonicalJson, tenantIdOf, type ActorRef, type DelegatedCredential, type JsonObject, type Principal, type SecretValue, type TenantScope, type WriteCondition } from '@ameen/kernel';
import { checkedText, invalid, iso, keyOf, recordedChange, recordRefusal, withVersion, writeOver, type IdentityDeps, type Stored } from './common.js';
import { actorOf, type Roles } from './roles.js';

export interface TokenExchangeRequest {
  /** The caller's own token, as it was presented. */
  readonly subjectToken: SecretValue;
  readonly subject: { readonly kind: ActorRef['kind']; readonly id: string };
  /** The downstream system the credential is for. */
  readonly audience: string;
  /** The tenant's settings for this audience, as stored. No secrets: credentials of the exchange itself are references. */
  readonly settings: JsonObject;
}

/** Exchanges a token at the tenant's token service (for example RFC 8693). Implemented by an adapter; constructed by the server. */
export interface TokenExchangePort {
  exchange(scope: TenantScope, request: TokenExchangeRequest): Promise<DelegatedCredential>;
}

export const EXCHANGES = 'identity.exchanges';
/** A delegated credential is for one call or a few; one that lasts longer than this is refused. */
const MAX_LIFETIME_MS = 3_600_000;
const NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/;

export interface ExchangeSetting {
  readonly audience: string;
  /** Names one of the exchangers the server registered. */
  readonly exchanger: string;
  readonly settings: JsonObject;
  readonly updatedAt: string;
  readonly updatedBy: ActorRef;
}

export interface Exchanges {
  /** Sets how the scope's tenant exchanges tokens for one audience. Needs `identity.manage`. */
  configure(scope: TenantScope, input: { readonly audience: string; readonly exchanger: string; readonly settings?: JsonObject; readonly by: Principal }, over?: WriteCondition): Promise<ExchangeSetting>;
  list(scope: TenantScope): Promise<readonly Stored<ExchangeSetting>[]>;
  /** Needs `identity.manage`. */
  remove(scope: TenantScope, audience: string, by: Principal): Promise<boolean>;
  /** `credential_missing` unless the principal carries a token, is the customer (or the customer's own agent) and the tenant has an exchange for the audience. */
  exchange(scope: TenantScope, principal: Principal, audience: string): Promise<DelegatedCredential>;
}

function missing(reason: string): PlatformError {
  return new PlatformError(ErrorCodes.CREDENTIAL_MISSING, `no delegated credential: ${reason}`, { details: { reason } });
}

async function exchange(deps: IdentityDeps, exchangers: Readonly<Record<string, TokenExchangePort>>, scope: TenantScope, principal: Principal, audience: string): Promise<DelegatedCredential> {
  const tenantId = tenantIdOf(scope);
  const refuse = async (reason: string): Promise<never> => {
    await recordRefusal(deps, scope, 'identity.exchange.refused', `audience:${keyOf(deps.crypto, String(audience))}`, { reason }, { kind: principal?.kind ?? 'system', id: String(principal?.id ?? 'unknown').slice(0, 256) || 'unknown' });
    throw missing(reason);
  };
  if (typeof audience !== 'string' || audience.length === 0 || audience.length > 512) return refuse('audience_invalid');
  if (principal?.tenantId !== tenantId) return refuse('other_tenant');
  // Only the person the call is for can lend their identity to it: never staff, a service or the platform's own agent.
  if (principal.kind !== 'customer' && principal.kind !== 'external_agent') return refuse('not_the_customer');
  if (principal.subjectToken === undefined) return refuse('no_subject_token');
  if (principal.expiresAt !== undefined && deps.clock.now() >= Date.parse(principal.expiresAt)) return refuse('principal_expired');
  const setting = (await deps.storage.kv.get<JsonObject>(scope, EXCHANGES, keyOf(deps.crypto, audience)))?.value as unknown as ExchangeSetting | undefined;
  if (!setting || setting.audience !== audience) return refuse('not_configured');
  const exchanger = Object.hasOwn(exchangers, setting.exchanger) ? exchangers[setting.exchanger] : undefined;
  if (!exchanger) return refuse('exchanger_not_registered');
  let credential: DelegatedCredential;
  try {
    credential = await exchanger.exchange(scope, { subjectToken: principal.subjectToken, subject: { kind: principal.kind, id: principal.id }, audience, settings: setting.settings });
  } catch {
    return refuse('exchange_failed');
  }
  const expires = Date.parse(credential?.expiresAt);
  const now = deps.clock.now();
  // What comes back is checked as well: a credential for another system, or one that outlives its purpose, is not handed on.
  if (credential?.audience !== audience || typeof credential.token?.reveal !== 'function') return refuse('exchange_answer_invalid');
  if (!Number.isFinite(expires) || expires <= now || expires - now > MAX_LIFETIME_MS) return refuse('exchange_answer_lifetime');
  return Object.freeze({ token: credential.token, audience, expiresAt: iso(expires) });
}

export function createExchanges(deps: IdentityDeps, roles: Pick<Roles, 'authorize'>, exchangers: Readonly<Record<string, TokenExchangePort>> = {}): Exchanges {
  return {
    async configure(scope, input, over = {}) {
      await roles.authorize(scope, input.by, 'identity.manage');
      const actor = actorOf(input.by);
      if (typeof input.exchanger !== 'string' || !NAME.test(input.exchanger)) throw invalid('exchanger must be a short lowercase name');
      const setting: ExchangeSetting = { audience: checkedText(input.audience, 'audience', 512), exchanger: input.exchanger, settings: input.settings ?? {}, updatedAt: iso(deps.clock.now()), updatedBy: actor };
      const key = keyOf(deps.crypto, setting.audience);
      const condition = await writeOver(deps, scope, EXCHANGES, key, over);
      await recordedChange(deps, scope, 'identity.exchange.configured', actor, `audience:${key}`, { audience: setting.audience, exchanger: setting.exchanger, settingsDigest: `sha-256:${deps.crypto.hash('sha-256', canonicalJson(setting.settings)).value}` }, () => deps.storage.kv.set(scope, EXCHANGES, key, setting as unknown as JsonObject, condition));
      return setting;
    },
    list: async (scope) => (await deps.storage.kv.list(scope, EXCHANGES, { limit: 1000 })).items.map((entry) => withVersion<ExchangeSetting>(entry)),
    async remove(scope, audience, by) {
      await roles.authorize(scope, by, 'identity.manage');
      const actor = actorOf(by);
      const key = keyOf(deps.crypto, checkedText(audience, 'audience', 512));
      return recordedChange(deps, scope, 'identity.exchange.removed', actor, `audience:${key}`, { audience }, () => deps.storage.kv.delete(scope, EXCHANGES, key));
    },
    exchange: (scope, principal, audience) => exchange(deps, exchangers, scope, principal, audience),
  };
}
