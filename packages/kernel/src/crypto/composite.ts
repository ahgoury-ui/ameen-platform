/**
 * Composite signatures: one message signed under several algorithms, for records that must stay
 * verifiable if one algorithm is broken (a classical and a post-quantum signature on a checkpoint).
 *
 * Each component signs a header (a reserved prefix and the sorted list of all algorithms in the
 * composite) followed by the message. So a component cannot be removed to make a weaker composite.
 * Plain `sign` and `verify` refuse any message that starts with the reserved prefix, so a component
 * is never a valid plain signature and a plain signature is never a valid component.
 */
import { ErrorCodes, PlatformError } from '../errors.js';
import { ALGORITHMS, COMPOSITE_SIGNATURE, assertAllowed, isAlgorithmId, specOf, type SignatureAlgorithm } from './algorithms.js';
import { rawSign } from './asymmetric.js';
import type { Availability } from './availability.js';
import { toBase64Url, toBuffer, type BytesLike } from './encoding.js';
import type { VerifyOptions } from './hash.js';
import { keyMaterial } from './keys.js';
import { invalidSignature, verifyWith, type SigningKey, type VerifyKey } from './signature.js';
import { readValue, type CompositeSignature, type Signature } from './values.js';

const MAX_COMPONENTS = 8;
/** Component algorithm names are untrusted text that goes into the signed header: keep them to the registry's alphabet. */
const COMPONENT_ALGORITHM_PATTERN = /^[a-z0-9-]{1,64}$/;

export interface CompositeVerifyOptions extends VerifyOptions<SignatureAlgorithm> {
  /** Algorithms that must each be present and valid. Never empty. */
  readonly require: readonly SignatureAlgorithm[];
}

export interface CompositeVerification {
  /** Components that were checked and are valid, in the composite's order. */
  readonly verified: readonly SignatureAlgorithm[];
  /** Components that were not required and could not be checked here, because this runtime lacks the algorithm. */
  readonly unverified: readonly string[];
}

function boundMessage(algs: readonly string[], message: BytesLike): Buffer {
  const header = Buffer.from(`ameen.${COMPOSITE_SIGNATURE}\n${[...algs].sort().join(',')}\n`, 'utf8');
  return Buffer.concat([header, toBuffer(message)]);
}

function invalid(detail: string): PlatformError {
  return new PlatformError(ErrorCodes.VALIDATION_FAILED, detail);
}

/** Signs with every key. One key per algorithm; components are stored sorted by algorithm. */
export function signComposite(availability: Availability, keys: readonly SigningKey[], message: BytesLike): CompositeSignature {
  if (!Array.isArray(keys) || keys.length === 0 || keys.length > MAX_COMPONENTS) throw invalid('a composite signature needs 1 to 8 keys');
  const materials = (keys as readonly SigningKey[]).map((key) => ({ key, material: keyMaterial(key, 'private', 'signature', 'signing') }));
  const algs = keys.map((key) => key.alg);
  if (new Set(algs).size !== algs.length) throw invalid('a composite signature takes one key per algorithm');
  algs.forEach((alg) => availability.ensure(alg));
  const bound = boundMessage(algs, message);
  const signatures = materials
    .map(({ key, material }): Signature => ({ alg: key.alg, kid: key.kid, value: toBase64Url(rawSign(ALGORITHMS[key.alg], material, bound)) }))
    .sort((left, right) => (left.alg < right.alg ? -1 : 1));
  return { alg: COMPOSITE_SIGNATURE, signatures };
}

interface Component {
  readonly alg: string;
  readonly kid: string;
  readonly value: Buffer;
}

function readComposite(signature: CompositeSignature): Component[] {
  const outer = readValue(signature, 'composite signature', [], 'none');
  if (outer.alg !== COMPOSITE_SIGNATURE) throw new PlatformError(ErrorCodes.ALGORITHM_UNSUPPORTED, 'unknown composite signature format');
  const parts: unknown = signature.signatures;
  if (!Array.isArray(parts) || parts.length === 0 || parts.length > MAX_COMPONENTS) throw invalid('a composite signature has 1 to 8 components');
  const components = parts.map((part): Component => {
    const { alg, kid, bytes } = readValue(part, 'composite component', ['value'], 'any');
    if (!COMPONENT_ALGORITHM_PATTERN.test(alg)) throw invalid('a composite component names a malformed algorithm');
    return { alg, kid, value: bytes.value };
  });
  if (new Set(components.map((part) => part.alg)).size !== components.length) throw invalid('a composite signature has one component per algorithm');
  return components;
}

/**
 * Every algorithm in `require` must be present and valid, and every other component this runtime
 * can check must be valid too. A component whose algorithm this runtime lacks is reported in
 * `unverified` when it was not required, and fails the call with `algorithm_unsupported` when it was.
 */
export function verifyComposite(
  availability: Availability,
  signature: CompositeSignature,
  message: BytesLike,
  keys: VerifyKey | readonly VerifyKey[],
  options: CompositeVerifyOptions,
): CompositeVerification {
  const required = options?.require;
  if (!Array.isArray(required) || required.length === 0) throw invalid('name at least one required algorithm');
  const components = readComposite(signature);
  components.forEach((part) => assertAllowed(part.alg, options.allow));
  for (const alg of required) {
    specOf('signature', alg);
    availability.ensure(alg);
  }
  for (const alg of required) {
    if (!components.some((part) => part.alg === alg)) throw invalidSignature(`required ${alg} signature is missing from the composite`);
  }
  const bound = boundMessage(components.map((part) => part.alg), message);
  const verified: SignatureAlgorithm[] = [];
  const unverified: string[] = [];
  for (const part of components) {
    const known = isAlgorithmId(part.alg) && ALGORITHMS[part.alg].kind === 'signature';
    if (!known || !availability.isAvailable(part.alg)) {
      unverified.push(part.alg);
      continue;
    }
    verifyWith(keys, part.alg as SignatureAlgorithm, part.kid, part.value, bound);
    verified.push(part.alg as SignatureAlgorithm);
  }
  return { verified, unverified };
}
