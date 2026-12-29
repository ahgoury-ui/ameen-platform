/** What a verification is asked and what it answers. */
import type { FindingRun } from './finding-runs.js';
import type { CryptoRegistry, Digest, HashAlgorithm, PublicKeyRecord, SignatureAlgorithm } from '@ameen/kernel';

export type FindingCode =
  | 'malformed'
  | 'wrong_ledger'
  | 'records_missing'
  | 'out_of_order'
  | 'hash_mismatch'
  | 'broken_link'
  | 'algorithm_refused'
  | 'checkpoint_invalid'
  | 'receipt_invalid'
  | 'purge_invalid'
  | 'recovery_invalid'
  | 'unauthorised_gap'
  | 'truncated'
  | 'head_mismatch'
  | 'head_unsigned'
  | 'witness_mismatch'
  | 'unsigned_tail'
  | 'manifest_invalid';

export interface Finding {
  readonly code: FindingCode;
  /** The record the finding is about, when it is about one. */
  readonly sequence?: number;
  readonly detail: string;
}

export interface LedgerVerification {
  /** True only when there is no finding at all. */
  readonly ok: boolean;
  readonly ledger: string;
  readonly firstSequence: number;
  readonly lastSequence: number;
  readonly records: number;
  readonly checkpoints: number;
  readonly receipts: number;
  readonly purges: number;
  /** The highest sequence that a valid checkpoint covers; 0 when none does. Records after it are not yet signed for. */
  readonly checkpointedThrough: number;
  readonly findings: readonly Finding[];
  /** Damage that a signed recovery in the ledger accounts for. It is still there and still shown; `ok` does not count it. */
  readonly accepted: readonly Finding[];
  /** Present where more was found than is listed one by one: the findings of one kind and one cause that follow each other, taken together. */
  readonly runs?: readonly FindingRun[];
  /** Signed recoveries in the ledger. */
  readonly recoveries: number;
  /** Things a reader should know that are not defects, such as a signature component this runtime cannot check. */
  readonly notices: readonly string[];
}

/** What must be there. It comes from the signed manifest of an export, or from the store's own bounds. */
export interface ChainExpectation {
  readonly ledger: string;
  readonly firstSequence: number;
  /** `firstSequence - 1` when no record is expected. */
  readonly lastSequence: number;
  readonly head?: Digest;
  /** The last checkpoint record the ledger is known to have had: the record at that sequence must be that checkpoint. */
  readonly witness?: { readonly sequence: number; readonly hash: Digest };
}

export interface VerifierOptions {
  /** Public keys obtained from a source the verifier trusts. Never empty. */
  readonly trustedKeys: readonly PublicKeyRecord[];
  /** Signature algorithms every checkpoint, purge and receipt must carry. Default: `ed25519`. */
  readonly requireAlgorithms?: readonly SignatureAlgorithm[];
  /** Hash algorithms accepted in the chain. Default: every hash the registry knows. */
  readonly allowHashes?: readonly HashAlgorithm[];
  /** The last record must be a checkpoint, so that nothing is unsigned. True for exports. */
  readonly requireSignedHead?: boolean;
  /**
   * The limit of records after the last checkpoint that the writer of this node keeps. More than
   * this many at the end is pointed out in a notice: a node with another setting may have written
   * them. More than `MAX_UNSIGNED`, which no limit allows, is a finding. 0 or absent: not checked.
   */
  readonly maxUnsignedTail?: number;
  readonly crypto?: CryptoRegistry;
}

/** A valid recovery that was read, and the checkpoint right after it. */
export interface SeenRecovery {
  readonly sequence: number;
  readonly state: Digest;
  readonly checkpoint: { readonly sequence: number; readonly hash: Digest } | undefined;
}
