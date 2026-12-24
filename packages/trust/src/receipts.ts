/**
 * Receipts: the signed record of a request for an action, in the kernel's shape. A receipt is
 * signed, stored as a record of the tenant's ledger, and found again by its id.
 */
import { ErrorCodes, PlatformError, canonicalJson, type JsonObject, type Receipt, type ReceiptBody, type StoragePort, type TenantId, type TenantScope } from '@ameen/kernel';
import { readRecords, type ChainWriter } from './chain.js';
import { checkReceiptBody } from './checks.js';
import type { LedgerSigner } from './signer.js';
import { tenantTarget } from './targets.js';

/** Key-value namespace: receipt id to the sequence of its record. */
export const RECEIPT_INDEX = 'trust.receipts';

export interface ReceiptDeps {
  readonly storage: StoragePort;
  readonly signer: LedgerSigner;
  readonly writer: ChainWriter;
}

/**
 * Signs and stores. Nothing is stored when the signer fails: an unsigned receipt is not evidence.
 * The ledger record is written before the index entry, so a receipt that can be found is always on the chain.
 */
export async function writeReceipt({ storage, signer, writer }: ReceiptDeps, scope: TenantScope, tenantId: TenantId, body: ReceiptBody): Promise<Receipt> {
  const id = checkReceiptBody(body, tenantId);
  const target = tenantTarget(storage, scope);
  if (await storage.kv.get(scope, RECEIPT_INDEX, id)) throw new PlatformError(ErrorCodes.CONFLICT, 'a receipt with this id already exists');
  // What is signed is the body as it will be stored and read back: plain JSON, without absent fields.
  const plain = JSON.parse(canonicalJson(body)) as JsonObject;
  const signature = await signer.sign(canonicalJson(plain));
  const receipt = { ...plain, signature } as unknown as Receipt;
  const [record] = await writer.append(target, [() => ({ kind: 'receipt', body: receipt as unknown as JsonObject })]);
  if (!record) throw new PlatformError(ErrorCodes.INTERNAL, 'no record was written');
  await storage.kv.set(scope, RECEIPT_INDEX, id, { sequence: record.sequence }, { ifVersion: 0 });
  return receipt;
}

export async function readReceipt(storage: StoragePort, scope: TenantScope, id: string): Promise<Receipt | undefined> {
  const { log } = tenantTarget(storage, scope);
  const entry = await storage.kv.get<{ sequence: number }>(scope, RECEIPT_INDEX, id);
  if (!entry || !Number.isSafeInteger(entry.value.sequence) || entry.value.sequence < 1) return undefined;
  const [record] = await readRecords(log, entry.value.sequence - 1, 1);
  if (record?.sequence === entry.value.sequence && record.kind === 'receipt' && record.body['id'] === id) return record.body as unknown as Receipt;
  // The record left with a retention purge: the index entry has nothing to point at any more.
  await storage.kv.delete(scope, RECEIPT_INDEX, id);
  return undefined;
}

export async function forgetReceipts(storage: StoragePort, scope: TenantScope, ids: readonly string[]): Promise<void> {
  for (const id of ids) await storage.kv.delete(scope, RECEIPT_INDEX, id);
}
