/** What the connectors that speak HTTP share: what a status means, and the credentials a request carries. */
import { ErrorCodes, type ConnectorCall, type ConnectorDef, type ErrorCode, type SecretsPort, type SecretValue, type TenantScope } from '@ameen/kernel';
import { fail, own } from '../common.js';
import { isHeaderName } from './rest-request.js';

const SECRET_HEADER_VALUE = /^[\x21-\x7e]([\x20-\x7e]*[\x21-\x7e])?$/;

/** What an HTTP status means for the caller. The body of an error answer is not read for it. */
export function statusCode(status: number): ErrorCode | undefined {
  if (status >= 200 && status < 300) return undefined;
  if (status === 401 || status === 403) return ErrorCodes.CREDENTIAL_MISSING;
  if (status === 404 || status === 410) return ErrorCodes.NOT_FOUND;
  if (status === 409 || status === 412) return ErrorCodes.CONFLICT;
  if (status === 408 || status === 504) return ErrorCodes.TIMEOUT;
  if (status === 429) return ErrorCodes.RATE_LIMITED;
  if (status >= 400 && status < 500) return ErrorCodes.VALIDATION_FAILED;
  return ErrorCodes.UNAVAILABLE;
}

/** The header the connector's own credential goes in, and how it is written there. */
export function authOf(connector: ConnectorDef): { readonly header: string; readonly bearer: boolean } {
  const auth = own(connector.settings, 'auth');
  const scheme = own(auth, 'scheme') ?? 'bearer';
  const header = own(auth, 'header') ?? (scheme === 'bearer' ? 'authorization' : undefined);
  if ((scheme !== 'bearer' && scheme !== 'header') || typeof header !== 'string' || (header !== 'authorization' && !isHeaderName(header))) throw fail(ErrorCodes.BINDING_MISSING, 'connector_auth_invalid');
  return { header, bearer: scheme === 'bearer' };
}

function reveal(secret: SecretValue): string {
  const value = secret.reveal();
  // The runtime repeats a bad header value in its own error, so a credential is checked before it gets there.
  if (!SECRET_HEADER_VALUE.test(value)) throw fail(ErrorCodes.CREDENTIAL_MISSING, 'credential_malformed');
  return value;
}

/** The headers that carry the connector's own credential and the caller's, made when they are sent. */
export async function credentials(secrets: SecretsPort | undefined, scope: TenantScope, connector: ConnectorDef, call: Pick<ConnectorCall, 'delegated'>): Promise<() => Record<string, string>> {
  const auth = authOf(connector);
  let ownSecret: SecretValue | undefined;
  if (connector.credentialRef !== undefined) {
    if (!secrets) throw fail(ErrorCodes.CREDENTIAL_MISSING, 'no_secret_store');
    try {
      ownSecret = await secrets.resolve(scope, connector.credentialRef);
    } catch {
      throw fail(ErrorCodes.CREDENTIAL_MISSING, 'credential_unresolved');
    }
  }
  const delegated = call.delegated;
  if (delegated) {
    // The caller's credential is for one system. It goes to the connector that says it is that system, and nowhere else.
    if (own(connector.settings, 'audience') !== delegated.audience) throw fail(ErrorCodes.CREDENTIAL_MISSING, 'audience_mismatch');
    if (ownSecret && auth.header === 'authorization') throw fail(ErrorCodes.CREDENTIAL_MISSING, 'credential_headers_collide');
  }
  return () => ({
    ...(ownSecret ? { [auth.header]: `${auth.bearer ? 'Bearer ' : ''}${reveal(ownSecret)}` } : {}),
    ...(delegated ? { authorization: `Bearer ${reveal(delegated.token)}` } : {}),
  });
}
