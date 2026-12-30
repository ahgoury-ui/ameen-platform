/**
 * Receipts: the signed record of a request for an action, in the kernel's shape. A receipt is
 * signed, stored as a record of the tenant's ledger, and found again by its id. An id is written
 * once: repeating a write with the same content returns the receipt that is stored, and the same
 * id with other content is refused, unless the id was only claimed, long ago, by a write that
 * never stored anything.
 */
import {
  ErrorCodes,
  PlatformError,
  canonicalJson,
  isPlatformError,
  type CryptoRegistry,
  type Digest,
  type JsonObject,
  type Receipt,
  type ReceiptBody,
  type StoragePort,
  type TenantId,
  type TenantScope,
} from '@ameen/kernel';
import { readRecords, type ChainLog, type ChainWriter, type Step, type Target } from './chain.js';
import { isHashAlgorithm, isPlainRecord, receiptMessage, recordDigest, sameDigest, type LedgerRecord, type LedgerSignature } from './format.js';
import { boundTexts, checkReceiptBody } from './receipt-shape.js';
import { checkOwnSignature, keysToCheck, type LedgerSigner } from './signer.js';
import { tenantTarget } from './targets.js';

/** Key-value namespace: receipt id to where its record is. */
export const RECEIPT_INDEX = 'trust.receipts';

export interface ReceiptDeps {
  readonly storage: StoragePort;
  readonly signer: LedgerSigner;
  readonly writer: ChainWriter;
  readonly crypto: CryptoRegistry;
  /** The time, in milliseconds. */
  readonly now: () => number;
}

/**
 * What the index holds for an id. It is written before the receipt: `after` is the end of the
 * ledger at that moment, so the receipt, once written, is a record after it; `body` is the digest
 * of the content the id stands for; `at` is when it was claimed; `sequence` is added when the
 * record is known.
 */
interface IndexEntry {
  readonly after: number;
  readonly body: Digest;
  readonly at?: number;
  readonly sequence?: number;
}

const PAGE = 500;
const ATTEMPTS = 4;
/**
 * A claim this old with no record on the ledger was left by a write that failed after it claimed
 * the id: another content may take the id over. A write checks that its claim still stands once
 * the claim is half this old.
 */
const ABANDONED_MS = 15 * 60_000;
/** How long a signature may wait for its record to be written before it is made again. */
const SIGNATURE_WAITS_MS = 60_000;

/** Thrown by the step that writes a receipt when it finds the id already on the chain. */
class AlreadyWritten {
  constructor(readonly record: LedgerRecord) {}
}

function damaged(detail: string): PlatformError {
  return new PlatformError(ErrorCodes.INTEGRITY_FAILED, detail);
}

function readEntry(value: unknown): IndexEntry {
  const body = isPlainRecord(value) ? value['body'] : undefined;
  const whole = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
  if (!isPlainRecord(value) || !whole(value['after']) || !isPlainRecord(body) || typeof body['alg'] !== 'string' || typeof body['value'] !== 'string') {
    throw damaged('the index entry of a receipt is unreadable');
  }
  if (value['sequence'] !== undefined && !whole(value['sequence'])) throw damaged('the index entry of a receipt is unreadable');
  return value as unknown as IndexEntry;
}

const isReceiptOf = (record: LedgerRecord, id: string): boolean => record.kind === 'receipt' && record.body['id'] === id;

/** The receipt with this id among the records after `after`, up to `through`. */
async function scan(log: ChainLog, id: string, after: number, through: number): Promise<LedgerRecord | undefined> {
  let at = after;
  while (at < through) {
    const records = await readRecords(log, at, Math.min(PAGE, through - at));
    const end = records.at(-1);
    if (!end || end.sequence <= at) return undefined;
    const found = records.find((record) => isReceiptOf(record, id));
    if (found) return found;
    at = end.sequence;
  }
  return undefined;
}

/** The record the index entry stands for, when it is on the ledger. */
async function find(log: ChainLog, id: string, entry: IndexEntry): Promise<LedgerRecord | undefined> {
  if (entry.sequence === undefined) {
    const { last, firstRetained } = await log.bounds();
    return scan(log, id, Math.max(entry.after, firstRetained - 1), last);
  }
  const [record] = await readRecords(log, entry.sequence - 1, 1);
  if (record?.sequence === entry.sequence && isReceiptOf(record, id)) return record;
  // Looked at after the read, so that a purge that runs meanwhile is seen: the record left with a retention purge.
  if (entry.sequence < (await log.bounds()).firstRetained) return undefined;
  throw damaged('the record a receipt was written to holds something else');
}

/** The time a receipt states for itself: what the key of a receipt from before signatures named their own time is held against. */
const receiptTime = (body: JsonObject): string | undefined => {
  const at = (body['timings'] as { readonly recordedAt?: unknown } | undefined)?.recordedAt;
  return typeof at === 'string' ? at : undefined;
};

/** The receipt a stored record holds, after checking that it is what was signed for this id. */
async function receiptOf({ signer, crypto, writer }: ReceiptDeps, target: Target, record: LedgerRecord, entry: IndexEntry): Promise<Receipt> {
  try {
    const { body, hash } = record;
    if (record.ledger !== target.ledger || !isHashAlgorithm(hash.alg) || !sameDigest(recordDigest(crypto, hash.alg, record), hash)) throw damaged('the stored receipt does not match its hash');
    if (!sameDigest(crypto.hash('sha-256', receiptMessage(body)), entry.body)) throw damaged('the stored receipt is not the one that was written under its id');
    checkOwnSignature(body['signature'] as unknown as LedgerSignature, receiptMessage(body), await keysToCheck(signer, body['signature'], crypto), crypto, receiptTime(body));
    return body as unknown as Receipt;
  } catch (error) {
    // A signer whose keys cannot be had now says nothing about the receipt: that is no damage, and is not reported as such.
    if (isPlatformError(error) && error.code === ErrorCodes.UNAVAILABLE) throw error;
    const known = isPlatformError(error) && error.code === ErrorCodes.INTEGRITY_FAILED;
    const refusal = known ? error : new PlatformError(ErrorCodes.INTEGRITY_FAILED, 'the stored receipt is not validly signed', { cause: error });
    writer.report(target.ledger, refusal);
    throw refusal;
  }
}

/** The entry of an id: the one that is there, or a new one that this call is the first to write. */
async function reserve({ storage, now }: ReceiptDeps, scope: TenantScope, log: ChainLog, id: string, body: Digest): Promise<IndexEntry> {
  for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
    const stored = await storage.kv.get(scope, RECEIPT_INDEX, id);
    const entry = stored && readEntry(stored.value);
    const { last, firstRetained } = await log.bounds();
    // An entry whose record a purge removed stands for nothing any more.
    if (entry && !(entry.sequence !== undefined && entry.sequence < firstRetained)) {
      if (sameDigest(entry.body, body)) return entry;
      const abandoned = entry.sequence === undefined && now() - (entry.at ?? 0) >= ABANDONED_MS && !(await scan(log, id, Math.max(entry.after, firstRetained - 1), last));
      if (!abandoned) throw new PlatformError(ErrorCodes.CONFLICT, 'a receipt with this id and other content exists, or is being written');
    }
    const fresh: IndexEntry = { after: last, body, at: now() };
    try {
      await storage.kv.set(scope, RECEIPT_INDEX, id, fresh as unknown as JsonObject, { ifVersion: stored?.version ?? 0 });
      return fresh;
    } catch (error) {
      if (!isPlatformError(error) || error.code !== ErrorCodes.CONFLICT) throw error;
    }
  }
  throw new PlatformError(ErrorCodes.CONFLICT, 'a receipt with this id is being written; try again');
}

/** Rejects when the id was given to another content since this write claimed it. */
async function stillClaimed({ storage }: ReceiptDeps, scope: TenantScope, id: string, entry: IndexEntry): Promise<void> {
  const stored = await storage.kv.get(scope, RECEIPT_INDEX, id);
  if (!stored || !sameDigest(readEntry(stored.value).body, entry.body)) throw new PlatformError(ErrorCodes.CONFLICT, 'this receipt id was given to another write meanwhile');
}

/**
 * Signs and stores. Nothing is stored when the signer fails: an unsigned receipt is not evidence.
 * The step that writes looks through every record since the id was first claimed, and the append
 * names the end it looked up to, so of any number of writers of one id exactly one record results.
 */
export async function writeReceipt(deps: ReceiptDeps, scope: TenantScope, tenantId: TenantId, body: ReceiptBody): Promise<Receipt> {
  const { storage, signer, writer, crypto } = deps;
  const id = checkReceiptBody(body, tenantId);
  const target = tenantTarget(storage, scope);
  // What is signed is the body as it will be stored and read back: plain JSON, without absent fields, every text within the bound.
  const plain: JsonObject = { ...boundTexts(crypto, JSON.parse(canonicalJson(body)) as JsonObject), id };
  const entry = await reserve(deps, scope, target.log, id, crypto.hash('sha-256', canonicalJson(plain)));
  const stored = await find(target.log, id, entry);
  if (stored) return receiptOf(deps, target, stored, entry);
  // A receipt may be completed days after what it records: it is signed with the key of now, and the signature says when.
  const sign = async (at = deps.now()): Promise<{ signature: LedgerSignature; at: number }> => ({ at, signature: await signer.sign(canonicalJson(plain)) });
  let signed = await sign();
  const receiptNow = (): Receipt => ({ ...plain, signature: signed.signature }) as unknown as Receipt;
  let looked = entry.after;
  const step: Step = async (after) => {
    const earlier = await scan(target.log, id, looked, after.sequence);
    // A receipt under this id that another content put there, after it took the id over, is a conflict and no damage.
    if (earlier) throw await stillClaimed(deps, scope, id, entry).then(() => new AlreadyWritten(earlier));
    looked = Math.max(looked, after.sequence);
    if (deps.now() - (entry.at ?? 0) >= ABANDONED_MS / 2) await stillClaimed(deps, scope, id, entry);
    // A signature that waited for its turn at the ledger is made again: its key may have ended meanwhile, and it would stand behind later records.
    if (deps.now() - signed.at >= SIGNATURE_WAITS_MS || deps.now() < signed.at) signed = await sign();
    return { kind: 'receipt', body: receiptNow() as unknown as JsonObject };
  };
  let record: LedgerRecord | undefined;
  try {
    [record] = await writer.append(target, [step]);
  } catch (error) {
    if (error instanceof AlreadyWritten) return receiptOf(deps, target, error.record, entry);
    throw error;
  }
  if (!record) throw new PlatformError(ErrorCodes.INTERNAL, 'no record was written');
  // The receipt is stored. Without this the next lookup finds it by looking through the records after `after`.
  await storage.kv.set(scope, RECEIPT_INDEX, id, { ...entry, sequence: record.sequence } as unknown as JsonObject).catch(() => undefined);
  return receiptNow();
}

/** The stored receipt, checked against its hash, its id and its signature. A receipt that fails the check is refused, and nothing is deleted. */
export async function readReceipt(deps: ReceiptDeps, scope: TenantScope, id: string): Promise<Receipt | undefined> {
  const target = tenantTarget(deps.storage, scope);
  const stored = await deps.storage.kv.get(scope, RECEIPT_INDEX, id);
  if (!stored) return undefined;
  let entry: IndexEntry;
  let record: LedgerRecord | undefined;
  try {
    entry = readEntry(stored.value);
    record = await find(target.log, id, entry);
  } catch (error) {
    deps.writer.report(target.ledger, error);
    throw error;
  }
  return record && receiptOf(deps, target, record, entry);
}

export async function forgetReceipts(storage: StoragePort, scope: TenantScope, ids: readonly string[]): Promise<void> {
  for (const id of ids) await storage.kv.delete(scope, RECEIPT_INDEX, id);
}
