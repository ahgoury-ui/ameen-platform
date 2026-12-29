/**
 * The stored and exported form of a ledger. These shapes and texts are a storage contract: a ledger
 * written today must verify for as long as it is kept. Fields are added only as optional, and a
 * change of meaning takes a new format label. See docs/decisions/0010-ledger-chain.md.
 */
import {
  ErrorCodes,
  HASH_ALGORITHMS,
  PlatformError,
  canonicalJson,
  type CompositeSignature,
  type CryptoRegistry,
  type Digest,
  type HashAlgorithm,
  type IsoTimestamp,
  type JsonObject,
  type PublicKeyRecord,
  type Signature,
  type TenantId,
} from '@ameen/kernel';

export const RECORD_LABEL = 'ameen.ledger-record-v1';
export const GENESIS_LABEL = 'ameen.ledger-genesis-v1';
export const CHECKPOINT_LABEL = 'ameen.ledger-checkpoint-v1';
export const PURGE_LABEL = 'ameen.ledger-purge-v1';
export const RECOVERY_LABEL = 'ameen.ledger-recovery-v1';
export const EXPORT_FORMAT = 'ameen.ledger-export-v1';

/** The ledger of the events that have no tenant. */
export const PLATFORM_LEDGER = 'platform';

export const RECORD_KINDS = Object.freeze(['entry', 'receipt', 'checkpoint', 'purge', 'recovery'] as const);
export type RecordKind = (typeof RECORD_KINDS)[number];

/**
 * A signature as the signer produced it: one algorithm, or several bound together. `signedAt` is
 * the time it was made at, by the signer's clock, and is signed with the message; what was signed
 * before signatures had it carries none, and is held against the time its statement names.
 */
export type LedgerSignature = (Signature | CompositeSignature) & { readonly signedAt?: string };

/**
 * One link of a chain. `hash` is taken over every other field, under the algorithm it names;
 * `previous` is the `hash` of the record before, exactly as stored, or the genesis digest for
 * sequence 1. Each record names its own algorithm, so a chain may change algorithm at any record.
 */
export interface LedgerRecord {
  /** `tenant/<tenant id>`, or `platform`. */
  readonly ledger: string;
  /** Position in the chain: 1 for the first record, then without gaps. */
  readonly sequence: number;
  readonly previous: Digest;
  readonly recordedAt: IsoTimestamp;
  readonly kind: RecordKind;
  readonly body: JsonObject;
  readonly hash: Digest;
}

/** What a checkpoint signs: the chain up to and including `sequence` ends in `hash`. */
export interface CheckpointStatement {
  readonly ledger: string;
  /** The record the checkpoint covers: the one before the checkpoint record itself. 0 for an empty ledger. */
  readonly sequence: number;
  readonly hash: Digest;
  readonly createdAt: IsoTimestamp;
}

/** What a purge signs: the records up to and including `through` were removed on purpose. */
export interface PurgeStatement {
  readonly ledger: string;
  readonly through: number;
  /** The hash of record `through`: what the first record that remains names as its `previous`. */
  readonly anchor: Digest;
  readonly reason: string;
  /** Where the purge removed the front of a run a recovery accepted: what is left of it on the records that remain, so that it stays accepted. */
  readonly runs?: readonly AcceptedRun[];
  readonly purgedAt: IsoTimestamp;
}

/** One piece of damage a recovery accepts: what is wrong, at which record, and that record exactly as it was found. */
export interface AcceptedDamage {
  readonly code: string;
  readonly sequence: number;
  /** The digest of the record as it was found, with what stood before it where that matters. The same finding on another content is new damage. */
  readonly found: Digest;
}

/** Findings of one kind and one cause on records that follow each other, accepted together where there are more than can be listed one by one. */
export interface AcceptedRun {
  readonly code: string;
  /** The first and the last record of the run, and how many findings lie between them. */
  readonly from: number;
  readonly through: number;
  readonly count: number;
  /** A digest over every record of the run as it was found, in their order. One more, one less or one changed is new damage. */
  readonly found: Digest;
}

/** What a recovery signs: the ledger was found damaged, two people decided, and it is continued from here. */
export interface RecoveryStatement {
  readonly ledger: string;
  /** The record the ledger is continued from: the one before the recovery record itself. 0 when nothing was left. */
  readonly sequence: number;
  readonly hash: Digest;
  readonly accepted: readonly AcceptedDamage[];
  /** Present where more was wrong than is listed one by one: the same damage as runs, and `accepted` holds what is in none of them. */
  readonly runs?: readonly AcceptedRun[];
  /** What else was wrong and ends with the recovery: the codes of findings about the ledger's end or its remembered checkpoint. */
  readonly noted: readonly string[];
  /** The last record the ledger is known to have had, when it ended before it: what lay between is lost. */
  readonly lostThrough?: number;
  /** Set when nothing was damaged: the ledger before this one was erased with its tenant, and this is the first record of a new one. */
  readonly beganAgain?: true;
  /** The digest of the damage as it was put before the people who decided. */
  readonly state: Digest;
  readonly reason: string;
  readonly approvedBy: readonly string[];
  readonly recoveredAt: IsoTimestamp;
}

/** What the signature of an export covers. */
export interface ExportManifest {
  readonly ledger: string;
  readonly firstSequence: number;
  readonly lastSequence: number;
  /** The hash of record `lastSequence`. */
  readonly head: Digest;
  readonly exportedAt: IsoTimestamp;
}

/** The first line of an export. `keys` are for convenience: a verifier trusts keys it got elsewhere. */
export interface ExportHeader {
  readonly format: typeof EXPORT_FORMAT;
  readonly manifest: ExportManifest;
  readonly signature: LedgerSignature;
  readonly keys: readonly PublicKeyRecord[];
}

export function ledgerOfTenant(tenantId: TenantId): string {
  return `tenant/${tenantId}`;
}

export function isHashAlgorithm(value: unknown): value is HashAlgorithm {
  return typeof value === 'string' && (HASH_ALGORITHMS as readonly string[]).includes(value);
}

export function sameDigest(left: Digest, right: Digest): boolean {
  return left.alg === right.alg && left.value === right.value;
}

/** What `previous` is for the first record of a ledger: it ties the chain to its ledger's name. */
export function genesisDigest(crypto: CryptoRegistry, alg: HashAlgorithm, ledger: string): Digest {
  return crypto.hash(alg, `${GENESIS_LABEL}\n${ledger}`);
}

export type UnhashedRecord = Omit<LedgerRecord, 'hash'>;

export function recordDigest(crypto: CryptoRegistry, alg: HashAlgorithm, record: UnhashedRecord): Digest {
  const { ledger, sequence, previous, recordedAt, kind, body } = record;
  return crypto.hash(alg, `${RECORD_LABEL}\n${canonicalJson({ ledger, sequence, previous, recordedAt, kind, body })}`);
}

export function checkpointMessage(statement: CheckpointStatement): string {
  return `${CHECKPOINT_LABEL}\n${canonicalJson(statement)}`;
}

export function purgeMessage(statement: PurgeStatement): string {
  return `${PURGE_LABEL}\n${canonicalJson(statement)}`;
}

export function recoveryMessage(statement: RecoveryStatement): string {
  return `${RECOVERY_LABEL}\n${canonicalJson(statement)}`;
}

export function manifestMessage(manifest: ExportManifest): string {
  return `${EXPORT_FORMAT}\n${canonicalJson(manifest)}`;
}

/** The text a receipt's signature covers: the canonical JSON of its body, as the kernel contract says. */
export function receiptMessage(receipt: JsonObject): string {
  const { signature: _signature, ...body } = receipt;
  return canonicalJson(body);
}

/**
 * One line of an export. U+2028 and U+2029 are written as escapes: JSON allows them raw inside a
 * text, and tools that split lines on them would cut a record in two. The parsed value is the same.
 */
export function exportLine(value: unknown): string {
  return JSON.stringify(value).replaceAll('\u2028', '\\u2028').replaceAll('\u2029', '\\u2029');
}

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
}

function isDigestShape(value: unknown): value is Digest {
  return isPlainRecord(value) && Object.keys(value).length === 2 && typeof value['alg'] === 'string' && typeof value['value'] === 'string';
}

const RECORD_FIELDS = ['body', 'hash', 'kind', 'ledger', 'previous', 'recordedAt', 'sequence'];

/**
 * Reads an untrusted value as a record. Returns the reason when it is not one. A field that the
 * hash does not cover is refused, so nothing unprotected can travel inside a record.
 */
export function readRecord(value: unknown): LedgerRecord | string {
  if (!isPlainRecord(value)) return 'a record must be an object';
  const keys = Object.keys(value).sort();
  if (keys.length !== RECORD_FIELDS.length || keys.some((key, index) => key !== RECORD_FIELDS[index])) return 'a record has exactly the fields of the format';
  const { ledger, sequence, previous, recordedAt, kind, body, hash } = value;
  if (typeof ledger !== 'string' || ledger === '') return 'a record names its ledger';
  if (typeof sequence !== 'number' || !Number.isSafeInteger(sequence) || sequence < 1) return 'a sequence is a positive whole number';
  if (!isDigestShape(previous) || !isDigestShape(hash)) return 'a record carries two digests that name their algorithm';
  if (typeof recordedAt !== 'string') return 'a record states when it was written';
  if (typeof kind !== 'string' || !(RECORD_KINDS as readonly string[]).includes(kind)) return 'unknown kind of record';
  if (!isPlainRecord(body)) return 'a record has a body';
  return { ledger, sequence, previous, recordedAt, kind: kind as RecordKind, body: body as JsonObject, hash };
}

/** For data the ledger itself stored: anything else than a record is damage. */
export function storedRecord(value: unknown): LedgerRecord {
  const record = readRecord(value);
  if (typeof record === 'string') throw new PlatformError(ErrorCodes.INTEGRITY_FAILED, `the stored ledger is damaged: ${record}`);
  return record;
}
