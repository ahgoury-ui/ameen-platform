import type {
  AeadAlgorithm,
  AlgorithmId,
  AsymmetricAlgorithm,
  HashAlgorithm,
  KemAlgorithm,
  KeyPairAlgorithm,
  MacAlgorithm,
  SecretKeyAlgorithm,
  SignatureAlgorithm,
  VerificationAlgorithm,
} from './algorithms.js';
import { decrypt, encrypt, type AeadKey, type AeadOptions } from './aead.js';
import { Availability, type CryptoCapabilityReport } from './availability.js';
import { signComposite, verifyComposite, type CompositeVerification, type CompositeVerifyOptions } from './composite.js';
import type { BytesLike } from './encoding.js';
import { formatDigest, hash, parseDigest, verifyDigest, type VerifyOptions } from './hash.js';
import { fromJoseAlgorithm, importPublicJwk, type JOSE_ALGORITHMS, type JoseAlgorithm } from './jose.js';
import { deriveBytes, deriveKey, type DeriveInput } from './kdf.js';
import { decapsulate, encapsulate, type DecapsulationKey, type Encapsulated, type EncapsulationKey, type SharedSecret } from './kem.js';
import {
  exportPrivateKey,
  exportPublicKey,
  exportSecretKey,
  generateKeyPair,
  generateSecretKey,
  importPrivateKey,
  importPublicKey,
  importSecretKey,
  publicKeyOf,
  type KeyOptions,
  type KeyPair,
  type PrivateKey,
  type PublicKey,
  type SecretKey,
} from './keys.js';
import { mac, verifyMac, type MacKey } from './mac.js';
import { constantTimeEqual, randomBytes, randomToken } from './random.js';
import { sign, verify, type SigningKey, type VerifyKey } from './signature.js';
import type { Ciphertext, CompositeSignature, Digest, Encapsulation, MacTag, PrivateKeyRecord, PublicKeyRecord, Signature } from './values.js';

export interface CryptoRegistryOptions {
  /** Algorithms this registry refuses even where the runtime has them, as if they were missing. */
  readonly disabled?: readonly AlgorithmId[];
}

/**
 * Every cryptographic operation of the platform. Outputs name their algorithm; checks read the
 * algorithm from the value, refuse what is unknown, unavailable, not allowed or not the key's, and
 * throw on any failure. Nothing returns a boolean that could be ignored, except `constantTimeEqual`.
 */
export interface CryptoRegistry {
  capabilities(): CryptoCapabilityReport;
  isAvailable(alg: string): boolean;

  hash(alg: HashAlgorithm, data: BytesLike): Digest;
  verifyDigest(digest: Digest, data: BytesLike, options?: VerifyOptions<HashAlgorithm>): void;
  formatDigest(digest: Digest): string;
  parseDigest(text: string): Digest;

  generateSecretKey<A extends SecretKeyAlgorithm>(alg: A, options?: KeyOptions): SecretKey<A>;
  importSecretKey<A extends SecretKeyAlgorithm>(input: { readonly alg: A; readonly kid?: string; readonly bytes: Uint8Array }): SecretKey<A>;
  exportSecretKey(key: SecretKey): Uint8Array;

  mac(key: MacKey, data: BytesLike): MacTag;
  verifyMac(keys: MacKey | readonly MacKey[], tag: MacTag, data: BytesLike, options?: VerifyOptions<MacAlgorithm>): void;

  deriveBytes(input: DeriveInput & { readonly length: number }): Uint8Array;
  deriveKey<A extends SecretKeyAlgorithm>(input: DeriveInput & { readonly derive: KeyOptions & { readonly alg: A } }): SecretKey<A>;

  encrypt(key: AeadKey, plaintext: BytesLike, options?: AeadOptions): Ciphertext;
  decrypt(keys: AeadKey | readonly AeadKey[], sealed: Ciphertext, options?: AeadOptions & VerifyOptions<AeadAlgorithm>): Uint8Array;

  generateSigningKeyPair<A extends SignatureAlgorithm>(alg: A, options?: KeyOptions): KeyPair<A>;
  sign<A extends SignatureAlgorithm>(key: PrivateKey<A>, message: BytesLike): Signature<A>;
  verify(signature: Signature, message: BytesLike, keys: VerifyKey | readonly VerifyKey[], options?: VerifyOptions<VerificationAlgorithm>): void;
  signComposite(keys: readonly SigningKey[], message: BytesLike): CompositeSignature;
  verifyComposite(
    signature: CompositeSignature,
    message: BytesLike,
    keys: VerifyKey | readonly VerifyKey[],
    options: CompositeVerifyOptions,
  ): CompositeVerification;

  generateKemKeyPair<A extends KemAlgorithm>(alg: A, options?: KeyOptions): KeyPair<A>;
  encapsulate(key: EncapsulationKey): Encapsulated;
  decapsulate(keys: DecapsulationKey | readonly DecapsulationKey[], encapsulation: Encapsulation, options?: VerifyOptions<KemAlgorithm>): SharedSecret;

  importPublicKey<A extends AsymmetricAlgorithm>(record: PublicKeyRecord<A>): PublicKey<A>;
  importPrivateKey<A extends KeyPairAlgorithm>(record: PrivateKeyRecord<A>): PrivateKey<A>;
  /** A public key published as a JWK, for verifying tokens under one JOSE algorithm. Verification only. */
  importPublicJwk<J extends JoseAlgorithm>(jwk: unknown, joseAlg: J, options?: KeyOptions): PublicKey<(typeof JOSE_ALGORITHMS)[J]>;
  /** The registry id of a JOSE `alg` name; `algorithm_unsupported` for `none` and anything not listed. */
  fromJoseAlgorithm(name: unknown): VerificationAlgorithm;
  exportPublicKey<A extends AsymmetricAlgorithm>(key: PublicKey<A>): Required<PublicKeyRecord<A>>;
  exportPrivateKey<A extends KeyPairAlgorithm>(key: PrivateKey<A>): Required<PrivateKeyRecord<A>>;
  publicKeyOf<A extends KeyPairAlgorithm>(key: PrivateKey<A>): PublicKey<A>;

  randomBytes(length: number): Uint8Array;
  randomToken(bytes?: number): string;
  constantTimeEqual(left: BytesLike, right: BytesLike): boolean;
}

export function createCryptoRegistry(options: CryptoRegistryOptions = {}): CryptoRegistry {
  const availability = new Availability(options.disabled ?? []);
  return Object.freeze<CryptoRegistry>({
    capabilities: () => availability.report(),
    isAvailable: (alg) => availability.isAvailable(alg),
    hash: (alg, data) => hash(availability, alg, data),
    verifyDigest: (digest, data, verifyOptions) => verifyDigest(availability, digest, data, verifyOptions),
    formatDigest,
    parseDigest,
    generateSecretKey: (alg, keyOptions) => generateSecretKey(availability, alg, keyOptions),
    importSecretKey: (input) => importSecretKey(availability, input),
    exportSecretKey,
    mac: (key, data) => mac(availability, key, data),
    verifyMac: (keys, tag, data, verifyOptions) => verifyMac(availability, keys, tag, data, verifyOptions),
    deriveBytes: (input) => deriveBytes(availability, input),
    deriveKey: (input) => deriveKey(availability, input),
    encrypt: (key, plaintext, aeadOptions) => encrypt(availability, key, plaintext, aeadOptions),
    decrypt: (keys, sealed, aeadOptions) => decrypt(availability, keys, sealed, aeadOptions),
    generateSigningKeyPair: (alg, keyOptions) => generateKeyPair(availability, 'signature', alg, keyOptions),
    sign: (key, message) => sign(availability, key, message),
    verify: (signature, message, keys, verifyOptions) => verify(availability, signature, message, keys, verifyOptions),
    signComposite: (keys, message) => signComposite(availability, keys, message),
    verifyComposite: (signature, message, keys, compositeOptions) => verifyComposite(availability, signature, message, keys, compositeOptions),
    generateKemKeyPair: (alg, keyOptions) => generateKeyPair(availability, 'kem', alg, keyOptions),
    encapsulate: (key) => encapsulate(availability, key),
    decapsulate: (keys, encapsulation, verifyOptions) => decapsulate(availability, keys, encapsulation, verifyOptions),
    importPublicKey: (record) => importPublicKey(availability, record),
    importPrivateKey: (record) => importPrivateKey(availability, record),
    importPublicJwk: (jwk, joseAlg, keyOptions) => importPublicJwk(availability, jwk, joseAlg, keyOptions),
    fromJoseAlgorithm,
    exportPublicKey,
    exportPrivateKey,
    publicKeyOf,
    randomBytes,
    randomToken,
    constantTimeEqual,
  });
}

/** The registry of this process, with whatever the runtime offers. */
export const cryptoRegistry: CryptoRegistry = createCryptoRegistry();
