/**
 * Reading a token in JWS compact form (RFC 7515, RFC 7519) before anything in it is trusted:
 * size, shape, encoding and JSON are checked here; nothing here verifies a signature.
 */
import { isPlatformError, type PlatformError } from '@ameen/kernel';
import { unauthenticated } from './common.js';
import { isObject, parseStrictJson } from './strict-json.js';

/** Identity providers issue tokens of 1 to 3 kB; a token above this is refused unread. */
export const MAX_TOKEN_CHARS = 8192;
const SEGMENT = /^[A-Za-z0-9_-]+$/;
const HEADER_BOUNDS = { maxDepth: 3, maxValues: 32 };
const CLAIM_BOUNDS = { maxDepth: 8, maxValues: 512 };
const utf8 = new TextDecoder('utf-8', { fatal: true });

export interface DecodedToken {
  readonly header: Readonly<Record<string, unknown>>;
  readonly claims: Readonly<Record<string, unknown>>;
  /** The first two segments with the dot between them: exactly the bytes that were signed. */
  readonly signingInput: string;
  /** The third segment, still base64url. */
  readonly signature: string;
}

/** The bytes of one segment, which must be unpadded base64url in its one canonical spelling. */
function segmentBytes(segment: string, what: string): Buffer {
  const bytes = SEGMENT.test(segment) ? Buffer.from(segment, 'base64url') : undefined;
  if (!bytes || bytes.toString('base64url') !== segment) throw unauthenticated('token_malformed', `the token's ${what} is not base64url`);
  return bytes;
}

function jsonObject(segment: string, what: string, bounds: typeof HEADER_BOUNDS): Record<string, unknown> {
  let value: unknown;
  try {
    value = parseStrictJson(utf8.decode(segmentBytes(segment, what)), bounds);
  } catch (error) {
    if (isPlatformError(error) && error.code === 'unauthenticated') throw error;
    throw unauthenticated('token_malformed', `the token's ${what} is not acceptable JSON`, error);
  }
  if (!isObject(value)) throw unauthenticated('token_malformed', `the token's ${what} is not an object`);
  return value;
}

/**
 * Splits and decodes a token. `unauthenticated` (reason `token_malformed` or `token_too_large`)
 * unless it is three base64url segments, the first two of which are JSON objects without a repeated
 * member name and within the bounds on nesting and size. An unsigned token ("alg none") has an
 * empty third segment and is refused here already; so is an encrypted token, which has five.
 */
export function decodeToken(token: string, maxChars: number = MAX_TOKEN_CHARS): DecodedToken {
  if (typeof token !== 'string' || token.length === 0) throw unauthenticated('token_malformed', 'no token');
  if (token.length > maxChars) throw unauthenticated('token_too_large', `a token has at most ${maxChars} characters`);
  const segments = token.split('.');
  if (segments.length !== 3) throw unauthenticated('token_malformed', 'a token has three segments');
  const [head, body, signature] = segments as [string, string, string];
  if (signature.length === 0) throw unauthenticated('token_unsigned', 'the token has no signature');
  segmentBytes(signature, 'signature');
  return Object.freeze({ header: jsonObject(head, 'header', HEADER_BOUNDS), claims: jsonObject(body, 'payload', CLAIM_BOUNDS), signingInput: `${head}.${body}`, signature });
}

/** The issuer a token names, unverified: good for finding the configuration to verify it against, and for nothing else. */
export function unverifiedIssuer(token: string): string {
  const issuer = decodeToken(token).claims['iss'];
  if (typeof issuer !== 'string' || issuer.length === 0 || issuer.length > 512) throw unauthenticated('issuer_missing', 'the token names no issuer');
  return issuer;
}

export type TokenRefusal = PlatformError;
