/**
 * Verification of a token against one issuer's configuration. The order matters: the algorithm is
 * judged against the configuration before any key is looked at, the key is found among that
 * issuer's keys only and must be of the type the algorithm needs, the signature is checked, and
 * only then is any claim read as true.
 */
import { JOSE_ALGORITHMS, isPlatformError, type Clock, type CryptoRegistry, type JoseAlgorithm, type VerificationAlgorithm } from '@ameen/kernel';
import { unauthenticated } from './common.js';
import type { IssuerConfig } from './issuer-config.js';
import { decodeToken, type DecodedToken } from './jwt.js';
import type { KeySource } from './jwks.js';

export interface VerifiedToken {
  readonly issuer: string;
  readonly subject: string;
  readonly audiences: readonly string[];
  /** Milliseconds since the epoch. */
  readonly expiresAt: number;
  readonly issuedAt: number;
  readonly algorithm: JoseAlgorithm;
  readonly keyId: string;
  /** Every claim of the payload, now verified. */
  readonly claims: Readonly<Record<string, unknown>>;
}

export interface TokenVerifierDeps {
  readonly keys: KeySource;
  readonly clock: Clock;
  readonly crypto: CryptoRegistry;
}

/** Header members by which a token would bring or point to its own key. A token never chooses the key it is checked with. */
const KEY_CARRYING_HEADERS = ['jwk', 'jku', 'x5u', 'x5c'];
const TOKEN_TYPES = ['jwt', 'at+jwt', 'application/jwt', 'application/at+jwt'];
/** One second before 10000-01-01: later times are not times. */
const MAX_SECONDS = 253_402_300_799;
const MAX_AUDIENCES = 16;

/** The algorithm the token asks for, if the issuer's configuration accepts it. Nothing from the token widens the list. */
function acceptedAlgorithm(header: Readonly<Record<string, unknown>>, config: IssuerConfig): JoseAlgorithm {
  const name = header['alg'];
  if (typeof name !== 'string' || name.length === 0) throw unauthenticated('algorithm_missing', 'the token names no algorithm');
  if (!config.algorithms.includes(name as JoseAlgorithm) || !Object.hasOwn(JOSE_ALGORITHMS, name)) throw unauthenticated('algorithm_not_allowed', 'the token asks for an algorithm this issuer is not configured for');
  return name as JoseAlgorithm;
}

function checkHeader(header: Readonly<Record<string, unknown>>): string {
  if (header['crit'] !== undefined) throw unauthenticated('critical_header', 'the token requires an extension that is not understood');
  for (const name of KEY_CARRYING_HEADERS) if (header[name] !== undefined) throw unauthenticated('key_in_token', 'the token carries or points to its own key');
  const type = header['typ'];
  if (type !== undefined && (typeof type !== 'string' || !TOKEN_TYPES.includes(type.toLowerCase()))) throw unauthenticated('token_type', 'this is not a kind of token that is accepted');
  const kid = header['kid'];
  if (typeof kid !== 'string' || kid.length === 0 || kid.length > 256) throw unauthenticated('key_id_missing', 'the token does not name its key');
  return kid;
}

async function checkSignature(deps: TokenVerifierDeps, config: IssuerConfig, token: DecodedToken, alg: JoseAlgorithm, kid: string): Promise<void> {
  const published = await deps.keys.keysFor(config, kid);
  if (published.length === 0) throw unauthenticated('key_unknown', 'this issuer has no key with that id');
  const registryAlg: VerificationAlgorithm = JOSE_ALGORITHMS[alg];
  let refusal: unknown;
  for (const jwk of published.slice(0, 4)) {
    try {
      // The import refuses a key of another type, curve or declared algorithm: an RSA key never verifies an EC token, and so on.
      const key = deps.crypto.importPublicJwk(jwk, alg, { kid });
      deps.crypto.verify({ alg: registryAlg, kid, value: token.signature }, token.signingInput, key, { allow: [registryAlg] });
      return;
    } catch (error) {
      refusal = error;
    }
  }
  const code = isPlatformError(refusal) ? refusal.code : 'internal';
  throw unauthenticated(code === 'signature_invalid' ? 'signature_invalid' : 'key_unusable', 'the signature of the token was not verified', refusal);
}

/** A time claim in seconds: a number, not a text, within the range of real times. */
function seconds(claims: Readonly<Record<string, unknown>>, name: string, required: boolean): number | undefined {
  const value = claims[name];
  if (value === undefined && !required) return undefined;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > MAX_SECONDS) throw unauthenticated('time_claim_invalid', `the token's ${name} is missing or not a time`);
  return value;
}

function checkTimes(claims: Readonly<Record<string, unknown>>, config: IssuerConfig, nowMs: number): { expiresAt: number; issuedAt: number } {
  const skew = config.clockSkewSeconds ?? 60;
  const now = nowMs / 1000;
  const expires = seconds(claims, 'exp', true) as number;
  const issued = seconds(claims, 'iat', true) as number;
  const notBefore = seconds(claims, 'nbf', false);
  if (now >= expires + skew) throw unauthenticated('token_expired', 'the token has expired');
  if (notBefore !== undefined && now + skew < notBefore) throw unauthenticated('token_not_yet_valid', 'the token is not valid yet');
  if (now + skew < issued) throw unauthenticated('token_from_the_future', 'the token says it was issued in the future');
  if (now - issued > (config.maxTokenAgeSeconds ?? 86_400) + skew) throw unauthenticated('token_too_old', 'the token was issued too long ago');
  return { expiresAt: expires * 1000, issuedAt: issued * 1000 };
}

function checkAudience(claims: Readonly<Record<string, unknown>>, config: IssuerConfig): string[] {
  const raw = claims['aud'];
  const audiences = typeof raw === 'string' ? [raw] : raw;
  if (!Array.isArray(audiences) || audiences.length === 0 || audiences.length > MAX_AUDIENCES || !audiences.every((audience) => typeof audience === 'string' && audience.length > 0)) {
    throw unauthenticated('audience_invalid', 'the token names no audience');
  }
  if (!(audiences as string[]).some((audience) => config.audiences.includes(audience))) throw unauthenticated('audience_mismatch', 'the token was issued for someone else');
  const party = claims['azp'];
  if (party !== undefined && config.authorizedParties !== undefined && (typeof party !== 'string' || !config.authorizedParties.includes(party))) throw unauthenticated('party_not_authorized', 'the token was issued to a client that is not accepted');
  return audiences as string[];
}

/**
 * Verifies a token. Rejects with `unauthenticated` and a `details.reason`, or with `unavailable`
 * when the issuer's keys cannot be had; resolves only for a token that passed every check.
 */
export async function verifyToken(deps: TokenVerifierDeps, config: IssuerConfig, token: string): Promise<VerifiedToken> {
  const decoded = decodeToken(token);
  const algorithm = acceptedAlgorithm(decoded.header, config);
  const keyId = checkHeader(decoded.header);
  await checkSignature(deps, config, decoded, algorithm, keyId);
  const { claims } = decoded;
  if (claims['iss'] !== config.issuer) throw unauthenticated('issuer_mismatch', 'the token is from another issuer');
  const audiences = checkAudience(claims, config);
  const times = checkTimes(claims, config, deps.clock.now());
  const subject = claims['sub'];
  if (typeof subject !== 'string' || subject.length === 0 || subject.length > 256 || !subject.isWellFormed()) throw unauthenticated('subject_missing', 'the token names no subject');
  return Object.freeze({ issuer: config.issuer, subject, audiences, ...times, algorithm, keyId, claims });
}
