import type { SecretValue } from '../secret-value.js';
import type { TenantId } from '../tenant/scope.js';
import type { ActorKind, AuthLevel, IsoTimestamp } from './common.js';

/**
 * An authenticated caller inside one tenant. It travels with a turn so that calls to the tenant's
 * systems can run as this caller.
 */
export interface Principal {
  readonly kind: ActorKind;
  readonly id: string;
  readonly tenantId: TenantId;
  readonly authLevel: AuthLevel;
  readonly roles: readonly string[];
  /** What an agent or a delegated caller may do. */
  readonly scopes: readonly string[];
  /**
   * Which labelled documents this caller may be told about. Set by the identity module from a
   * verified token, by the issuer's own configuration; never from anything else a caller sends.
   * Absent: public documents only.
   */
  readonly accessLabels?: readonly string[];
  readonly authenticatedAt: IsoTimestamp;
  readonly expiresAt?: IsoTimestamp;
  /**
   * The person behind this principal, when it is not itself that person: who issued the API key it
   * signed in with (through however many keys), or whom an agent acts for. Set by the identity
   * module from what the platform itself recorded, never from anything the caller supplies. Where
   * two people are required, this person counts as the one acting. Absent on a person's own sign-in
   * and on a credential no person stands behind.
   */
  readonly responsible?: { readonly kind: ActorKind; readonly id: string };
  /**
   * The caller's own token, kept only so it can be exchanged for a downstream credential. It lives
   * in memory for the turn: as a `SecretValue` it prints and serialises as `[secret]`, so a
   * principal that is logged or stored carries no token, and a stored one cannot be exchanged.
   */
  readonly subjectToken?: SecretValue;
}

/** A short-lived credential for one downstream system, issued so that the call runs as the customer. */
export interface DelegatedCredential {
  readonly token: SecretValue;
  /** The system the credential is for. A connector must not send it anywhere else. */
  readonly audience: string;
  readonly expiresAt: IsoTimestamp;
}
