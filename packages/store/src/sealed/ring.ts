/** The keys of one tenant for one purpose, unwrapped, and what they seal and open. */
import { ErrorCodes, PlatformError, isPlatformError, type AeadKey, type Ciphertext, type CryptoRegistry, type MacKey, type TenantId } from '@ameen/kernel';

/** What kind of thing a ciphertext belongs to. */
export type SealedKind = 'kv' | 'documents' | 'events' | 'jobs' | 'blobs';

const ALG = 'aes-256-gcm';
/** Keys derived for groups are kept this many at most; then they are derived again. */
const MAX_DERIVED = 2048;

/** What the opening of an envelope says when its form is not the one the platform writes. */
const FORM_ERRORS: readonly string[] = [ErrorCodes.VALIDATION_FAILED, ErrorCodes.ALGORITHM_UNSUPPORTED, ErrorCodes.ALGORITHM_NOT_ALLOWED, ErrorCodes.ALGORITHM_MISMATCH];

/** Sealed with a key this node does not have among the keys it loaded: another node may have made it since. */
export class UnknownKeyId extends PlatformError {
  constructor(readonly keyId: string) {
    super(ErrorCodes.CREDENTIAL_MISSING, 'sealed store: the key this was sealed with is not among the keys of the tenant');
  }
}

export class Ring {
  readonly #derived = new Map<string, AeadKey>();
  readonly #keys: ReadonlyMap<string, Uint8Array>;
  readonly #crypto: CryptoRegistry;

  /** `strict`: everything of the tenant was sealed from its first row, so a row that is not sealed was not written by the platform. */
  constructor(readonly tenantId: TenantId, readonly current: string, keys: ReadonlyMap<string, Uint8Array>, crypto: CryptoRegistry, readonly loadedAt: number, readonly strict = false) {
    this.#keys = keys;
    this.#crypto = crypto;
  }

  has(keyId: string): boolean {
    return this.#keys.has(keyId);
  }

  /** A key for one group, so that no key seals more than that. */
  #keyFor(keyId: string, kind: SealedKind, group: string): AeadKey {
    const name = JSON.stringify([keyId, kind, group]);
    const known = this.#derived.get(name);
    if (known) return known;
    const bytes = this.#keys.get(keyId);
    if (!bytes) throw new UnknownKeyId(keyId);
    const key = this.#crypto.deriveKey({ alg: 'hkdf-sha-256', ikm: bytes, info: JSON.stringify(['ameen.sealed.v1', kind, group]), derive: { alg: ALG, kid: keyId } });
    if (this.#derived.size >= MAX_DERIVED) this.#derived.clear();
    this.#derived.set(name, key);
    return key;
  }

  /** What is authenticated with the ciphertext: a row moved to another tenant, group or entry does not open. */
  #place(kind: SealedKind, group: string, entry: string): string {
    return JSON.stringify(['ameen.sealed.v1', this.tenantId, kind, group, entry]);
  }

  seal(kind: SealedKind, group: string, entry: string, plain: Uint8Array): Ciphertext {
    return this.#crypto.encrypt(this.#keyFor(this.current, kind, group), plain, { aad: this.#place(kind, group, entry) });
  }

  open(kind: SealedKind, group: string, entry: string, sealed: Ciphertext): Uint8Array {
    const damaged = (): PlatformError => new PlatformError(ErrorCodes.INTEGRITY_FAILED, 'sealed store: a sealed value is not whole');
    if (typeof sealed?.kid !== 'string' || sealed.kid === '') throw damaged();
    // A key that is not on the list is no damage: another node may have made it since, and the caller loads the list again.
    const key = this.#keyFor(sealed.kid, kind, group);
    try {
      return this.#crypto.decrypt(key, sealed, { aad: this.#place(kind, group, entry), allow: [ALG] });
    } catch (error) {
      // The platform wrote every envelope. One whose form does not fit, or that names another algorithm, was changed since: that is damage, like one that does not authenticate.
      if (isPlatformError(error) && FORM_ERRORS.includes(error.code)) throw damaged();
      throw error;
    }
  }

  /** A key for keyed digests, from the first key of the list: it never changes, so that what was named stays findable. */
  macKey(first: string): MacKey {
    const bytes = this.#keys.get(first);
    if (!bytes) throw new PlatformError(ErrorCodes.CREDENTIAL_MISSING, 'sealed store: the tenant has no key for this');
    return this.#crypto.deriveKey({ alg: 'hkdf-sha-256', ikm: bytes, info: 'ameen.keyed-digest.v1', derive: { alg: 'hmac-sha-256', kid: first } });
  }
}
