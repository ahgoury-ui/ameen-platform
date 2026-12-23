import { createHmac } from 'node:crypto';
import { ErrorCodes, PlatformError } from '../errors.js';
import { assertAllowed, mismatch, specOf, type MacAlgorithm } from './algorithms.js';
import type { Availability } from './availability.js';
import { toBase64Url, toBuffer, type BytesLike } from './encoding.js';
import type { VerifyOptions } from './hash.js';
import { keyMaterial, selectKey, type SecretKey } from './keys.js';
import { constantTimeEqual } from './random.js';
import { readValue, type MacTag } from './values.js';

export type MacKey = SecretKey<MacAlgorithm>;

export function mac(availability: Availability, key: MacKey, data: BytesLike): MacTag {
  const material = keyMaterial(key, 'secret', 'mac', 'mac');
  availability.ensure(key.alg);
  const value = createHmac(specOf('mac', key.alg).node, material).update(toBuffer(data)).digest();
  return { alg: key.alg, kid: key.kid, value: toBase64Url(value) };
}

/** Recomputes the tag with the key the value names. `integrity_failed` when no key has that id or the tag differs. */
export function verifyMac(
  availability: Availability,
  keys: MacKey | readonly MacKey[],
  tag: MacTag,
  data: BytesLike,
  options: VerifyOptions<MacAlgorithm> = {},
): void {
  const { alg, kid, bytes } = readValue(tag, 'MAC tag', ['value'], true);
  specOf('mac', alg);
  assertAllowed(alg, options.allow);
  const key = selectKey(keys, kid);
  if (!key) throw new PlatformError(ErrorCodes.INTEGRITY_FAILED, 'no key with the id the MAC tag names');
  if (key.alg !== alg) throw mismatch(alg, key.alg);
  const expected = Buffer.from(mac(availability, key, data).value, 'base64url');
  if (!constantTimeEqual(expected, bytes.value)) throw new PlatformError(ErrorCodes.INTEGRITY_FAILED, 'MAC tag does not match the data');
}
