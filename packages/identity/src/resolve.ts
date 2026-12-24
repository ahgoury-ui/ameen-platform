/**
 * Which tenant a request is for. There are three ways to tell and exactly one is used, chosen by
 * what the request carries: an API key names its tenant, a token belongs to the tenant of its
 * issuer or names one in a claim, and a request with no credential belongs to the tenant of its
 * host name. A credential that is not accepted ends the matter: nothing else is tried, and there
 * is no tenant that requests fall to by default.
 */
import { ErrorCodes, PlatformError, isPlatformError, tenantScope, type SecretValue, type Tenant, type TenantHint, type TenantId } from '@ameen/kernel';
import { parseApiKey } from './api-keys.js';
import { isSecret, tenantOfToken, type Context } from './authenticate.js';
import { brief, forbidden, reasonOf, recordRefusal, unauthenticated } from './common.js';
import { unverifiedIssuer } from './jwt.js';
import { verifyToken } from './verify-token.js';

/** What is known of the tenant while a request is being resolved, for the record of a refusal. */
interface Trace {
  /** Set once a tenant is known to exist: only then is a refusal written to that tenant's ledger. */
  tenantId?: TenantId;
}

function missing(reason: string): PlatformError {
  return new PlatformError(ErrorCodes.TENANT_MISSING, 'nothing identifies a tenant for this request', { details: { reason } });
}

async function tenantRecord(context: Context, tenantId: TenantId): Promise<Tenant | undefined> {
  return (await context.outside((scope) => context.deps.platform.tenants.get(scope, tenantId)))?.tenant;
}

/** A credential was accepted; the tenant it is for must also be in service. */
function inService(tenant: Tenant | undefined): void {
  if (!tenant) throw unauthenticated('tenant_unknown', 'the credential is for no tenant of this platform');
  if (tenant.status !== 'active') throw forbidden('tenant_inactive', 'this tenant is not in service');
}

async function byKey(context: Context, key: SecretValue, trace: Trace): Promise<TenantId> {
  if (!isSecret(key)) throw unauthenticated('credential_unreadable');
  const parsed = parseApiKey(key.reveal());
  // The registry is read for every well-formed key, so that a tenant that does not exist costs what one that does costs.
  const tenant = parsed ? await tenantRecord(context, parsed.tenantId) : undefined;
  if (tenant) trace.tenantId = tenant.id;
  const result = await context.keys.check(key, tenantScope);
  if (!result.ok || !result.parsed) throw unauthenticated(result.reason ?? 'key_unknown', 'the API key was not accepted');
  inService(tenant);
  return result.parsed.tenantId;
}

async function byToken(context: Context, token: SecretValue, trace: Trace): Promise<TenantId> {
  if (!isSecret(token)) throw unauthenticated('credential_unreadable');
  const text = token.reveal();
  // Read before verification, and used for one thing: to find the configuration the token is then verified against.
  const located = await context.issuers.locate(unverifiedIssuer(text));
  if (!located) throw unauthenticated('issuer_unknown', 'no tenant accepts tokens of that issuer');
  if (located.tenantId !== undefined) trace.tenantId = located.tenantId;
  const verified = await verifyToken(context.tokens, located.config, text);
  const tenantId = tenantOfToken(located, verified);
  if (tenantId === undefined) throw missing('tenant_not_named');
  const tenant = await tenantRecord(context, tenantId);
  if (tenant) trace.tenantId = tenant.id;
  inService(tenant);
  return tenantId;
}

async function byHost(context: Context, host: unknown): Promise<TenantId> {
  if (host === undefined) throw missing('no_credential_no_host');
  const tenantId = await context.hosts.tenantOf(host);
  if (tenantId === undefined) throw missing('host_unknown');
  // Whether the name is unknown or its tenant is out of service is not told apart outside.
  if ((await tenantRecord(context, tenantId))?.status !== 'active') throw missing('tenant_inactive');
  return tenantId;
}

async function resolve(context: Context, hint: TenantHint, trace: Trace): Promise<TenantId> {
  const credential = hint?.credential;
  if (credential?.kind === 'none') return byHost(context, hint.host);
  let tenantId: TenantId;
  if (credential?.kind === 'api_key') tenantId = await byKey(context, credential.key, trace);
  else if (credential?.kind === 'bearer') tenantId = await byToken(context, credential.token, trace);
  else throw unauthenticated('credential_unreadable');
  // The host name is not asked who the tenant is, but it may not contradict the credential:
  // a credential of one tenant presented at the address of another is refused.
  const hosted = await context.hosts.tenantOf(hint.host);
  if (hosted !== undefined && hosted !== tenantId) {
    throw new PlatformError(ErrorCodes.TENANT_SCOPE_VIOLATION, 'the credential and the address belong to different tenants', { details: { reason: 'host_of_other_tenant' } });
  }
  return tenantId;
}

/** Runs outside any tenant's flow: the caller binds it so when the module is put together. */
export async function resolveTenant(context: Context, hint: TenantHint): Promise<TenantId> {
  const trace: Trace = {};
  try {
    return await resolve(context, hint, trace);
  } catch (error) {
    const refusal = isPlatformError(error) ? error : unauthenticated('credential_unreadable', undefined, error);
    const kind = hint?.credential?.kind;
    const data = { reason: reasonOf(refusal), code: refusal.code, credential: typeof kind === 'string' ? kind.slice(0, 16) : 'unknown', host: brief(hint?.host, 253) };
    // The record is written after the answer. Written before it, the answer would take as long as
    // the ledger of the tenant that was named, and a tenant that exists would answer later than one
    // that does not. Nothing was granted, so no act waits for this record.
    const { tenantId } = trace;
    context.recorder.later(() => (tenantId !== undefined
      ? recordRefusal(context.deps, tenantScope(tenantId), 'identity.tenant.refused', 'tenant-resolution', data)
      : context.outside((scope) => recordRefusal(context.deps, scope, 'identity.tenant.refused', 'tenant-resolution', data))));
    throw refusal;
  }
}
