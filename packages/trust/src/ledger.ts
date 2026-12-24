/**
 * The audit ledger: an append-only, hash-chained record per tenant, with signed checkpoints.
 * Other packages write through the kernel's `AuditLedgerPort`; reading, checkpoints, verification,
 * export and purge are this package's own interface, for the layers above.
 */
import {
  ErrorCodes,
  PlatformError,
  PlatformScope,
  bindTenantIterable,
  cryptoRegistry,
  isoTimestamp,
  systemClock,
  tenantIdOf,
  type AuditLedgerPort,
  type Clock,
  type CryptoRegistry,
  type HashAlgorithm,
  type IsoTimestamp,
  type JsonObject,
  type PublicKeyRecord,
  type SignatureAlgorithm,
  type StoragePort,
  type StreamBounds,
} from '@ameen/kernel';
import { ChainWriter, readRecords, type Target } from './chain.js';
import { checkEntry, checkText, checkTime, invalid } from './checks.js';
import { exportLines } from './export.js';
import { isHashAlgorithm, type LedgerRecord } from './format.js';
import { purgeChain, type LedgerPurgeResult } from './purge.js';
import { forgetReceipts, readReceipt, writeReceipt } from './receipts.js';
import type { LedgerSigner } from './signer.js';
import { platformTarget, targetOf, tenantTarget, type LedgerScope, type PlatformEventLog } from './targets.js';
import { ChainVerifier, type LedgerVerification } from './verify.js';

export interface AuditLedgerOptions {
  readonly storage: StoragePort;
  readonly signer: LedgerSigner;
  /** Where records that have no tenant are kept. Without it, `appendPlatform` refuses. */
  readonly platformLog?: PlatformEventLog;
  readonly clock?: Clock;
  readonly crypto?: CryptoRegistry;
  /** The algorithm of new records. Records already written keep theirs. Default `sha-256`. */
  readonly hashAlgorithm?: HashAlgorithm;
  /** A checkpoint is written once this many records follow the last one. Default 100; 0 writes them only on request. */
  readonly checkpointEvery?: number;
  readonly onCheckpointFailure?: (ledger: string, error: unknown) => void;
}

export interface LedgerPage {
  readonly records: readonly LedgerRecord[];
  readonly bounds: StreamBounds;
}

export interface LedgerVerifyOptions {
  /** Keys to trust instead of the signer's own published keys. */
  readonly trustedKeys?: readonly PublicKeyRecord[];
  readonly requireAlgorithms?: readonly SignatureAlgorithm[];
}

export interface AuditLedger extends AuditLedgerPort {
  /** Records after `afterSequence`, oldest first; at most `limit` (default 100, at most 1000). */
  read(scope: LedgerScope, options?: { readonly afterSequence?: number; readonly limit?: number }): Promise<LedgerPage>;
  /** Signs for everything written so far. */
  checkpoint(scope: LedgerScope): Promise<LedgerRecord>;
  /** Checks the stored ledger from its first retained record to its end. */
  verify(scope: LedgerScope, options?: LedgerVerifyOptions): Promise<LedgerVerification>;
  /** The lines of an export that verifies offline: a signed header, then every retained record. */
  export(scope: LedgerScope): AsyncIterable<string>;
  /** Removes the records written before `before`, leaving a signed statement of what was removed. */
  purge(scope: LedgerScope, options: { readonly before: IsoTimestamp; readonly reason?: string }): Promise<LedgerPurgeResult>;
  publicKeys(): Promise<readonly PublicKeyRecord[]>;
}

const PAGE = 500;

function settings(options: AuditLedgerOptions): { crypto: CryptoRegistry; clock: Clock; hashAlgorithm: HashAlgorithm; checkpointEvery: number } {
  const crypto = options.crypto ?? cryptoRegistry;
  const hashAlgorithm = options.hashAlgorithm ?? 'sha-256';
  const checkpointEvery = options.checkpointEvery ?? 100;
  if (!isHashAlgorithm(hashAlgorithm) || !crypto.isAvailable(hashAlgorithm)) throw new PlatformError(ErrorCodes.ALGORITHM_UNSUPPORTED, 'the ledger hash algorithm is not available');
  if (!Number.isSafeInteger(checkpointEvery) || checkpointEvery < 0) throw invalid('checkpointEvery must be a whole number, 0 or more');
  return { crypto, clock: options.clock ?? systemClock, hashAlgorithm, checkpointEvery };
}

async function verifyStored(target: Target, signer: LedgerSigner, crypto: CryptoRegistry, options: LedgerVerifyOptions): Promise<LedgerVerification> {
  const { ledger, log } = target;
  const { last, firstRetained } = await log.bounds();
  const witness = await log.readWitness();
  // A ledger that ends before a checkpoint it is known to have had was cut short.
  const expect = { ledger, firstSequence: firstRetained, lastSequence: Math.max(last, witness?.sequence ?? 0) };
  const verifier = new ChainVerifier(expect, {
    trustedKeys: options.trustedKeys ?? (await signer.publicKeys()),
    ...(options.requireAlgorithms ? { requireAlgorithms: options.requireAlgorithms } : {}),
    crypto,
  });
  let after = firstRetained - 1;
  while (after < last) {
    const events = await log.read(after, Math.min(PAGE, last - after));
    const end = events.at(-1);
    if (!end || end.sequence <= after) break;
    for (const event of events) verifier.add(event.data);
    after = end.sequence;
  }
  return verifier.finish();
}

export function createAuditLedger(options: AuditLedgerOptions): AuditLedger {
  const { storage, signer, platformLog } = options;
  const { crypto, clock, hashAlgorithm, checkpointEvery } = settings(options);
  const writer = new ChainWriter({ crypto, clock, signer, hashAlgorithm, checkpointEvery, onCheckpointFailure: options.onCheckpointFailure ?? (() => undefined) });
  const target = (scope: LedgerScope): Target => targetOf(storage, platformLog, scope);

  const appendEntry = async (to: Target, body: JsonObject): Promise<{ sequence: number; hash: LedgerRecord['hash'] }> => {
    const [record] = await writer.append(to, [() => ({ kind: 'entry', body })]);
    if (!record) throw new PlatformError(ErrorCodes.INTERNAL, 'no record was written');
    return { sequence: record.sequence, hash: record.hash };
  };

  return Object.freeze<AuditLedger>({
    append: async (scope, entry) => appendEntry(tenantTarget(storage, scope), checkEntry(entry)),
    appendPlatform: async (scope, entry) => appendEntry(platformTarget(platformLog, scope), checkEntry(entry)),
    writeReceipt: async (scope, body) => writeReceipt({ storage, signer, writer }, scope, tenantIdOf(scope), body),
    getReceipt: async (scope, receiptId) => readReceipt(storage, scope, checkText(receiptId, 'receipt id')),
    async read(scope, { afterSequence = 0, limit = 100 } = {}) {
      if (!Number.isSafeInteger(afterSequence) || afterSequence < 0) throw invalid('afterSequence must be a whole number, 0 or more');
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000) throw invalid('limit must be 1 to 1000');
      const { log } = target(scope);
      return { records: await readRecords(log, afterSequence, limit), bounds: await log.bounds() };
    },
    async checkpoint(scope) {
      const to = target(scope);
      return writer.exclusive(to.ledger, () => writer.checkpoint(to));
    },
    verify: async (scope, verifyOptions = {}) => verifyStored(target(scope), signer, crypto, verifyOptions),
    export(scope) {
      const to = target(scope);
      return bindTenantIterable(exportLines({ writer, signer, now: () => isoTimestamp(clock) }, to));
    },
    async purge(scope, { before, reason = 'retention' }) {
      const cutoff = checkTime(before, 'before');
      const to = target(scope);
      const { receiptIds, ...result } = await purgeChain({ writer, signer, crypto, now: () => isoTimestamp(clock) }, to, cutoff, checkText(reason, 'reason'));
      if (!PlatformScope.is(scope)) await forgetReceipts(storage, scope, receiptIds);
      return result;
    },
    publicKeys: () => signer.publicKeys(),
  });
}
