/**
 * Token exchange after RFC 8693: the customer's own token is exchanged at a token service for a
 * short-lived credential that one downstream system accepts. It is the adapter behind the identity
 * module's exchange port, and it lives here because it needs the outbound guard.
 *
 * Where a customer's token is sent is the operator's decision alone. Token services are named in
 * the configuration this adapter is built with: address, client and the audiences each may issue
 * for. A tenant's setting can pick one of them by name and add a scope; it cannot name an address.
 */
import { ErrorCodes, SecretValue, tenantIdOf, type DelegatedCredential, type JsonObject, type SecretRef, type SecretsPort, type TenantScope } from '@ameen/kernel';
import { fail, iso, isRecord, isText, own } from './common.js';
import type { Outbound } from './outbound/guard.js';

export interface TokenService {
  /** The token endpoint. Checked by the outbound guard like any other address. */
  readonly tokenEndpoint: string;
  readonly clientId: string;
  /** The client's secret, by reference. Sent as HTTP basic authentication. */
  readonly clientSecretRef?: SecretRef;
  /** The audiences this service may be asked for. */
  readonly audiences: readonly string[];
  /** The tenants that may use it. All when absent. */
  readonly tenants?: readonly string[];
  /** What kind of token the customer presents. Default: an access token. */
  readonly subjectTokenType?: string;
}

export interface TokenExchangerOptions {
  readonly outbound: Outbound;
  readonly secrets?: SecretsPort;
  /** By the name a tenant's setting refers to. */
  readonly services: Readonly<Record<string, TokenService>>;
  readonly clock: { now(): number };
  readonly timeoutMs?: number;
}

/** What the identity module hands over. The same shape as its `TokenExchangeRequest`. */
export interface ExchangeRequest {
  readonly subjectToken: SecretValue;
  readonly subject: { readonly kind: string; readonly id: string };
  readonly audience: string;
  readonly settings: JsonObject;
}

/** The same shape as the identity module's `TokenExchangePort`; the composition root passes it in `exchangers`. */
export interface TokenExchanger {
  exchange(scope: TenantScope, request: ExchangeRequest): Promise<DelegatedCredential>;
}

const GRANT = 'urn:ietf:params:oauth:grant-type:token-exchange';
const ACCESS_TOKEN = 'urn:ietf:params:oauth:token-type:access_token';
const SCOPE = /^[\x21\x23-\x5b\x5d-\x7e]+( [\x21\x23-\x5b\x5d-\x7e]+){0,31}$/;
const TOKEN = /^[\x21-\x7e]{1,8192}$/;
const DEFAULT_LIFETIME_S = 300;
const MAX_LIFETIME_S = 3600;

const refused = (reason: string): Error => fail(ErrorCodes.CREDENTIAL_MISSING, reason);

export function createTokenExchanger(options: TokenExchangerOptions): TokenExchanger {
  const { outbound, secrets, services, clock } = options;

  /** The operator's entry a tenant's setting names, when this tenant and this audience may use it. */
  function serviceFor(tenantId: string, request: ExchangeRequest): TokenService {
    const name = own(request.settings, 'service');
    const service = typeof name === 'string' && Object.hasOwn(services, name) ? services[name] : undefined;
    if (!service) throw refused('token_service_unknown');
    if (service.tenants !== undefined && !service.tenants.includes(tenantId)) throw refused('token_service_not_for_tenant');
    if (!service.audiences.includes(request.audience)) throw refused('audience_not_served');
    return service;
  }

  async function basic(scope: TenantScope, service: TokenService): Promise<Record<string, string>> {
    if (service.clientSecretRef === undefined) return {};
    if (!secrets) throw refused('no_secret_store');
    let secret: SecretValue;
    try {
      secret = await secrets.resolve(scope, service.clientSecretRef);
    } catch {
      throw refused('client_secret_unresolved');
    }
    return { authorization: `Basic ${Buffer.from(`${encodeURIComponent(service.clientId)}:${encodeURIComponent(secret.reveal())}`).toString('base64')}` };
  }

  return {
    async exchange(scope, request) {
      const service = serviceFor(tenantIdOf(scope), request);
      const scopeText = own(request.settings, 'scope');
      if (scopeText !== undefined && (typeof scopeText !== 'string' || !SCOPE.test(scopeText))) throw refused('scope_invalid');
      const pinned = await outbound.check(tenantIdOf(scope), service.tokenEndpoint);
      const form = new URLSearchParams({ grant_type: GRANT, subject_token: request.subjectToken.reveal(), subject_token_type: service.subjectTokenType ?? ACCESS_TOKEN, requested_token_type: ACCESS_TOKEN, audience: request.audience });
      if (service.clientSecretRef === undefined) form.set('client_id', service.clientId);
      if (typeof scopeText === 'string') form.set('scope', scopeText);
      let answer: unknown;
      try {
        const reply = await outbound.send(pinned, { method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded', ...(await basic(scope, service)) }, body: form.toString(), maxResponseBytes: 64 * 1024, timeoutMs: options.timeoutMs ?? 10_000 });
        if (reply.status !== 200) throw refused('token_service_refused');
        answer = JSON.parse(Buffer.from(reply.body).toString('utf8'));
      } catch {
        // Neither the request, which carries the customer's token, nor the answer is ever repeated in an error.
        throw refused('exchange_failed');
      }
      const token = own(answer, 'access_token');
      const type = own(answer, 'token_type');
      const lifetime = own(answer, 'expires_in') ?? DEFAULT_LIFETIME_S;
      if (!isRecord(answer) || typeof token !== 'string' || !TOKEN.test(token) || (type !== undefined && !(isText(type, 32) && /^(bearer|n_a)$/i.test(type)))) throw refused('exchange_answer_invalid');
      if (typeof lifetime !== 'number' || !Number.isFinite(lifetime) || lifetime <= 0) throw refused('exchange_answer_invalid');
      return Object.freeze({ token: new SecretValue(token), audience: request.audience, expiresAt: iso(clock.now() + Math.min(lifetime, MAX_LIFETIME_S) * 1000) });
    },
  };
}
