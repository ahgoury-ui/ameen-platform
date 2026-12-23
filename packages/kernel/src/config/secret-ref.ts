import { ErrorCodes, PlatformError } from '../errors.js';

/**
 * A pointer to a secret, such as `env:DATABASE_URL` or `file:/run/secrets/signing-key`. Configuration,
 * bindings and connector definitions hold references; only a `SecretsPort` adapter turns one into a value.
 */
export type SecretRef = `${string}:${string}`;

export interface ParsedSecretRef {
  readonly ref: SecretRef;
  readonly scheme: string;
  readonly locator: string;
}

/** The schemes every deployment has. Others are enabled in configuration (`secrets.schemes`). */
export const DEFAULT_SECRET_SCHEMES: readonly string[] = Object.freeze(['env', 'file']);

const SCHEME_PATTERN = /^[a-z][a-z0-9-]{0,31}$/;
const LOCATOR_PATTERN = /^[\x21-\x7e]{1,512}$/;

export function isSecretScheme(value: unknown): value is string {
  return typeof value === 'string' && SCHEME_PATTERN.test(value);
}

/**
 * Accepts `scheme:locator` where the scheme is one of `allowedSchemes`. Anything else is treated as
 * a possible secret value and refused; the error never repeats the input.
 */
export function parseSecretRef(value: string, allowedSchemes: readonly string[] = DEFAULT_SECRET_SCHEMES): ParsedSecretRef {
  const problem = secretRefProblem(value, allowedSchemes);
  if (problem) throw new PlatformError(ErrorCodes.VALIDATION_FAILED, `secret reference: ${problem}`);
  const separator = value.indexOf(':');
  return { ref: value as SecretRef, scheme: value.slice(0, separator), locator: value.slice(separator + 1) };
}

export function isSecretRef(value: unknown, allowedSchemes: readonly string[] = DEFAULT_SECRET_SCHEMES): value is SecretRef {
  return secretRefProblem(value, allowedSchemes) === undefined;
}

/** Why `value` is not a reference, in words that reveal nothing of it; `undefined` when it is one. */
export function secretRefProblem(value: unknown, allowedSchemes: readonly string[]): string | undefined {
  const expected = `must be a reference such as ${allowedSchemes.map((scheme) => `${scheme}:NAME`).join(' or ')}, never a secret value`;
  if (typeof value !== 'string') return expected;
  const separator = value.indexOf(':');
  if (separator <= 0) return expected;
  const scheme = value.slice(0, separator);
  const locator = value.slice(separator + 1);
  if (!SCHEME_PATTERN.test(scheme) || !allowedSchemes.includes(scheme)) return expected;
  if (!LOCATOR_PATTERN.test(locator)) return 'the part after the scheme must be 1 to 512 visible characters without spaces';
  return undefined;
}
