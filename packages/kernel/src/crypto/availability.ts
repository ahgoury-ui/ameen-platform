/**
 * Which algorithms this runtime can really perform. Each is probed once with a real operation, not
 * by checking that a function exists. Nothing is printed: the result is a report that the server
 * logs and the control plane shows.
 */
import * as nodeCrypto from 'node:crypto';
import { ErrorCodes, PlatformError } from '../errors.js';
import { ALGORITHMS, ALGORITHM_IDS, isAlgorithmId, type AlgorithmId, type AlgorithmKind, type AlgorithmSpec } from './algorithms.js';

export interface AlgorithmCapability {
  readonly id: AlgorithmId;
  readonly kind: AlgorithmKind;
  readonly postQuantum: boolean;
  readonly available: boolean;
  /** Present when the algorithm is unavailable: why, and what follows. */
  readonly notice?: string;
}

export interface CryptoCapabilityReport {
  readonly algorithms: readonly AlgorithmCapability[];
  /** One line per unavailable algorithm. Empty when everything is available. */
  readonly notices: readonly string[];
  /** Whether a post-quantum signature and a post-quantum key encapsulation are available. */
  readonly postQuantum: { readonly signature: boolean; readonly kem: boolean };
}

/** `encapsulate` and `decapsulate` are absent from older runtimes, so they are looked up, not imported by name. */
export interface KemFunctions {
  encapsulate(key: nodeCrypto.KeyObject): { sharedKey: Uint8Array; ciphertext: Uint8Array };
  decapsulate(key: nodeCrypto.KeyObject, ciphertext: Uint8Array): Uint8Array;
}

export function kemFunctions(): KemFunctions {
  const candidate = nodeCrypto as unknown as Partial<KemFunctions>;
  if (typeof candidate.encapsulate !== 'function' || typeof candidate.decapsulate !== 'function') {
    throw new Error('the runtime has no key encapsulation functions');
  }
  return { encapsulate: candidate.encapsulate, decapsulate: candidate.decapsulate };
}

type KeyType = Parameters<typeof nodeCrypto.generateKeyPairSync>[0];

/** Kernel-internal: makes a key pair of a runtime key type. */
export function generatePair(node: string): { publicKey: nodeCrypto.KeyObject; privateKey: nodeCrypto.KeyObject } {
  const generate = nodeCrypto.generateKeyPairSync as (type: KeyType) => { publicKey: nodeCrypto.KeyObject; privateKey: nodeCrypto.KeyObject };
  return generate(node as KeyType);
}

const PROBES: Readonly<Record<AlgorithmKind, (spec: AlgorithmSpec) => boolean>> = {
  hash: (spec) => nodeCrypto.createHash(spec.node).update('probe').digest().length === spec.outputBytes,
  mac: (spec) => nodeCrypto.createHmac(spec.node, Buffer.alloc(32)).update('probe').digest().length === spec.outputBytes,
  kdf: (spec) => nodeCrypto.hkdfSync(spec.node, Buffer.alloc(32), Buffer.alloc(0), Buffer.alloc(0), 32).byteLength === 32,
  aead: (spec) => {
    const options = { authTagLength: 16 } as nodeCrypto.CipherGCMOptions;
    const cipher = nodeCrypto.createCipheriv(spec.node as nodeCrypto.CipherGCMTypes, Buffer.alloc(32), Buffer.alloc(12), options);
    cipher.update('probe');
    cipher.final();
    return cipher.getAuthTag().length === 16;
  },
  signature: (spec) => {
    const pair = generatePair(spec.node);
    const message = Buffer.from('probe');
    return nodeCrypto.verify(null, message, pair.publicKey, nodeCrypto.sign(null, message, pair.privateKey));
  },
  kem: (spec) => {
    const pair = generatePair(spec.node);
    const kem = kemFunctions();
    const sent = kem.encapsulate(pair.publicKey);
    const received = kem.decapsulate(pair.privateKey, sent.ciphertext);
    return sent.sharedKey.length === 32 && Buffer.compare(sent.sharedKey, received) === 0;
  },
};

/** Why each probed algorithm failed; `undefined` when it works. Probing is done once per process. */
const probed = new Map<AlgorithmId, string | undefined>();

function probe(id: AlgorithmId): string | undefined {
  if (!probed.has(id)) {
    const spec = ALGORITHMS[id];
    let failure: string | undefined;
    try {
      if (!PROBES[spec.kind](spec)) failure = 'self-test gave a wrong result';
    } catch (error) {
      failure = error instanceof Error ? error.message : 'self-test failed';
    }
    probed.set(id, failure);
  }
  return probed.get(id);
}

export class Availability {
  readonly #disabled: ReadonlySet<AlgorithmId>;

  /** @param disabled algorithms to treat as unavailable whatever the runtime offers */
  constructor(disabled: readonly AlgorithmId[] = []) {
    for (const id of disabled) {
      if (!isAlgorithmId(id)) throw new PlatformError(ErrorCodes.VALIDATION_FAILED, 'cannot disable an unknown algorithm');
    }
    this.#disabled = new Set(disabled);
  }

  /** The notice for an unavailable algorithm; `undefined` when it is available. */
  #notice(id: AlgorithmId): string | undefined {
    if (this.#disabled.has(id)) return `${id} is disabled in this registry; operations that need it are refused`;
    const failure = probe(id);
    return failure === undefined ? undefined : `${id} is not available in this runtime (${failure}); operations that need it are refused`;
  }

  isAvailable(id: string): boolean {
    return isAlgorithmId(id) && this.#notice(id) === undefined;
  }

  /** Fails closed: `algorithm_unsupported` when the algorithm cannot be performed here. */
  ensure(id: AlgorithmId): void {
    const notice = this.#notice(id);
    if (notice !== undefined) throw new PlatformError(ErrorCodes.ALGORITHM_UNSUPPORTED, notice);
  }

  report(): CryptoCapabilityReport {
    const algorithms = ALGORITHM_IDS.map((id): AlgorithmCapability => {
      const { kind, postQuantum } = ALGORITHMS[id];
      const notice = this.#notice(id);
      return Object.freeze(notice === undefined ? { id, kind, postQuantum, available: true } : { id, kind, postQuantum, available: false, notice });
    });
    const has = (kind: AlgorithmKind): boolean => algorithms.some((item) => item.kind === kind && item.postQuantum && item.available);
    return Object.freeze({
      algorithms: Object.freeze(algorithms),
      notices: Object.freeze(algorithms.flatMap((item) => (item.notice === undefined ? [] : [item.notice]))),
      postQuantum: Object.freeze({ signature: has('signature'), kem: has('kem') }),
    });
  }
}
