/**
 * The id of a line: what the platform calls somebody who writes by a telephone number or an account
 * of a messenger and has not signed in. It says that it is the same line as before, and not who
 * holds it. It is no customer number of the tenant: no issuer may hand one out, and none is ever
 * passed to a system of the tenant as the customer's.
 */
export const LINE_PREFIX = 'line:';

const BASE64URL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const letter = (eighth: number): string => 'abcdefgh'[eighth] as string;
/** 22 characters of a digest are 132 bits: nobody finds two things of one name. */
const KEPT = 22;

/** A digest in base64url as 44 letters, so that no search for numbers takes a part of it for one. */
export const lettersOf = (digest: string): string => [...digest.slice(0, KEPT)].map((sign) => BASE64URL.indexOf(sign)).map((six) => letter(six >> 3) + letter(six & 7)).join('');

/** `digest`: keyed, in base64url. */
export const lineId = (channel: string, digest: string): string => `${LINE_PREFIX}${channel}:${lettersOf(digest)}`;
export const isLineId = (id: string | undefined): boolean => id?.startsWith(LINE_PREFIX) === true;
