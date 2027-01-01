/**
 * The audit ledger: an append-only, hash-chained record per tenant, with signed checkpoints.
 * Other packages write through the kernel's `AuditLedgerPort`; reading, checkpoints, verification,
 * export and purge are this package's own interface, for the layers above.
 */
import {
  ErrorCodes,
  PlatformError,
  PlatformScope,
  bindTenantContext,
  bindTenantIterable,
  cryptoRegistry,
  isoTimestamp,
  platformScope,
  systemClock,
  tenantIdOf,
  type AuditEntry,
  type AuditLedgerPort,
  type Clock,
  type CryptoRegistry,
  type HashAlgorithm,
  type IsoTimestamp,
  type JsonObject,
  type PublicKeyRecord,
  type StoragePort,
  type StreamBounds,
} from '@ameen/kernel';
import { ChainWriter, readRecords, type ChainSettings, type Target } from './chain.js';
import { checkEntry, checkText, checkTime, invalid } from './checks.js';
import { exportLines } from './export.js';
import { isHashAlgorithm, type LedgerRecord } from './format.js';
import { purgeChain, type LedgerPurgeResult } from './purge.js';
import { beginLedger, inspectLedger, recoverLedger, type LedgerDamage, type LedgerRecovery } from './recovery.js';
import { forgetReceipts, readReceipt, writeReceipt } from './receipts.js';
import type { LedgerSigner } from './signer.js';
import { readAgain, verifyStored, type LedgerVerifyOptions, type VerifiedLedger } from './stored.js';
import { platformTarget, targetOf, tenantTarget, type LedgerScope, type PlatformEventLog } from './targets.js';
import { MAX_UNSIGNED, type LedgerVerification } from './verify.js';

export interface AuditLedgerOptions {
  readonly storage: StoragePort;
  readonly signer: LedgerSigner;
  /** Where records that have no tenant are kept. Without it, `appendPlatform` refuses. */
  readonly platformLog?: PlatformEventLog;
  /** The reserved id the platform keeps its own data under, if it has one. What is recorded for it goes to the platform's ledger. */
  readonly platformTenant?: string;
  readonly clock?: Clock;
  readonly crypto?: CryptoRegistry;
  /** The algorithm of new records. Records already written keep theirs. Default `sha-256`. */
  readonly hashAlgorithm?: HashAlgorithm;
  /** A checkpoint is written once this many records follow the last one. Default 100, at most 1000; 0 writes them only on request. */
  readonly checkpointEvery?: number;
  /**
   * The most records that may follow the last checkpoint. A record that would exceed it is written
   * together with a checkpoint, or not at all when the signer cannot make one. Default: twice
   * `checkpointEvery`, at most 1000. It cannot be switched off while `checkpointEvery` is above 0.
   */
  readonly maxUnsigned?: number;
  /** Told each time a due checkpoint could not be written. Appends go on until `maxUnsigned` is reached. */
  readonly onCheckpointFailure?: (ledger: string, error: unknown) => void;
  /**
   * Told when an operation was refused because the stored ledger is not what was written. Trust
   * writes nothing to a ledger in that state; the composition root records the event elsewhere.
   */
  readonly onIntegrityFailure?: (ledger: string, error: PlatformError) => void | Promise<void>;
  /**
   * Waits before attempt number `attempt` (1 and up) of an append that another writer got in
   * before. Default: a random time below 2^attempt milliseconds, at most 64.
   */
  readonly pause?: (attempt: number) => Promise<void>;
}

export interface LedgerPage {
  readonly records: readonly LedgerRecord[];
  readonly bounds: StreamBounds;
}

export interface AuditLedger extends AuditLedgerPort {
  /** Records after `afterSequence`, oldest first; at most `limit` (default 100, at most 1000). */
  read(scope: LedgerScope, options?: { readonly afterSequence?: number; readonly limit?: number }): Promise<LedgerPage>;
  /**
   * Writes an entry unless there is one like it already: whoever stopped before learning that it was
   * written, and two servers in the same moment, leave one. Says whether it wrote.
   * `after`: the last record of which the caller knows that it is none; what follows is read.
   */
  appendOnce(scope: LedgerScope, entry: AuditEntry, options: { readonly after: number; readonly isSame: (record: LedgerRecord) => boolean }): Promise<boolean>;
  /** Signs for everything written so far. */
  checkpoint(scope: LedgerScope): Promise<LedgerRecord>;
  /** Checks the stored ledger from its first retained record to its end, and against the checkpoint remembered beside it. */
  verify(scope: LedgerScope, options?: LedgerVerifyOptions): Promise<LedgerVerification>;
  /** The lines of an export that verifies offline: a signed header, then every retained record. */
  export(scope: LedgerScope): AsyncIterable<string>;
  /** Removes the records written before `before`, leaving a signed statement of what was removed. Refused unless the whole ledger verifies. */
  purge(scope: LedgerScope, options: { readonly before: IsoTimestamp; readonly reason?: string }): Promise<LedgerPurgeResult>;
  /** What is wrong with the ledger, if anything, and the digest that names it. Changes nothing and reports nothing. */
  damage(scope: LedgerScope): Promise<LedgerDamage>;
  /**
   * Lets a damaged ledger go on, with a signed record of the damage in it. The caller makes sure
   * that two people decided it on exactly this damage; the record names them.
   */
  recover(scope: LedgerScope, recovery: LedgerRecovery): Promise<LedgerVerification>;
  publicKeys(): Promise<readonly PublicKeyRecord[]>;
  /** Begins the ledger of a tenant made again after it was erased, with a signed record of who decided that. For the caller that makes the tenant. */
  begin(scope: LedgerScope, decision: Omit<LedgerRecovery, 'state'>): Promise<void>;
  /**
   * How many refusals for damage `onIntegrityFailure` did not take, because it threw or rejected,
   * since this process started. Above 0, damage was found and the report of it was lost: alert on it.
   */
  unreportedRefusals(): number;
}

/** A writer reads back at most this many records to find the last checkpoint, so neither setting may exceed it. */
const MAX_SPAN = MAX_UNSIGNED;

function settings(options: AuditLedgerOptions): { crypto: CryptoRegistry; clock: Clock; hashAlgorithm: HashAlgorithm; checkpointEvery: number; maxUnsigned: number } {
  const crypto = options.crypto ?? cryptoRegistry;
  const hashAlgorithm = options.hashAlgorithm ?? 'sha-256';
  const checkpointEvery = options.checkpointEvery ?? 100;
  if (!isHashAlgorithm(hashAlgorithm) || !crypto.isAvailable(hashAlgorithm)) throw new PlatformError(ErrorCodes.ALGORITHM_UNSUPPORTED, 'the ledger hash algorithm is not available');
  if (!Number.isSafeInteger(checkpointEvery) || checkpointEvery < 0 || checkpointEvery > MAX_SPAN) throw invalid(`checkpointEvery must be a whole number from 0 to ${MAX_SPAN}`);
  const maxUnsigned = options.maxUnsigned ?? Math.min(2 * checkpointEvery, MAX_SPAN);
  if (!Number.isSafeInteger(maxUnsigned) || maxUnsigned < Math.max(checkpointEvery, checkpointEvery > 0 ? 2 : 0) || maxUnsigned > MAX_SPAN) {
    throw invalid(`maxUnsigned must be a whole number from checkpointEvery (and at least 2) to ${MAX_SPAN}; 0 only when checkpointEvery is 0`);
  }
  return { crypto, clock: options.clock ?? systemClock, hashAlgorithm, checkpointEvery, maxUnsigned };
}

/** A wait of random length, longer with each attempt: of several writers that collided, one comes back first. */
function randomPause(crypto: CryptoRegistry): (attempt: number) => Promise<void> {
  return (attempt) => {
    const [high = 0, low = 0] = crypto.randomBytes(2);
    const ms = (Math.min(2 ** attempt, 64) * (high * 256 + low)) / 65_536;
    return new Promise((resolve) => setTimeout(resolve, ms));
  };
}

/**
 * What the ledger is given and calls later belongs to whoever made the ledger, not to the tenant
 * whose flow happens to be running when it is called: a reporter that records on the platform's
 * ledger, or a signer that fetches a key, must be able to ask for the platform scope. So each is
 * tied to the context in force when the ledger is made (the kernel's rule for anything kept for later).
 */
function bound(options: AuditLedgerOptions): { signer: LedgerSigner; onCheckpointFailure: ChainSettings['onCheckpointFailure']; onIntegrityFailure: ChainSettings['onIntegrityFailure'] } {
  const { signer } = options;
  return {
    signer: { sign: bindTenantContext((message: string) => signer.sign(message)), publicKeys: bindTenantContext((named?: Parameters<LedgerSigner['publicKeys']>[0]) => signer.publicKeys(named)) },
    onCheckpointFailure: bindTenantContext(options.onCheckpointFailure ?? (() => undefined)),
    onIntegrityFailure: bindTenantContext(options.onIntegrityFailure ?? (() => undefined)),
  };
}

function twoPeople(approvedBy: readonly string[]): string[] {
  const people = approvedBy.map((person) => checkText(person, 'approver'));
  if (new Set(people).size < 2) throw invalid('a recovery is decided by two people');
  return people;
}

async function writeEntry(writer: ChainWriter, to: Target, body: JsonObject): Promise<{ sequence: number; hash: LedgerRecord['hash'] }> {
  const [record] = await writer.append(to, [() => ({ kind: 'entry', body })]);
  if (!record) throw new PlatformError(ErrorCodes.INTERNAL, 'no record was written');
  return { sequence: record.sequence, hash: record.hash };
}

/** One like it is there already. */
class Found extends Error {}

/** Every record up to the end it would follow is looked at first, and the store takes it at that end only. When somebody else got in, what they wrote is looked at too. */
async function writeOnce(writer: ChainWriter, to: Target, body: JsonObject, { after, isSame }: Parameters<AuditLedger['appendOnce']>[2]): Promise<boolean> {
  let seen = after;
  try {
    await writer.append(to, [async ({ sequence }) => {
      while (seen < sequence) {
        const records = await readRecords(to.log, seen, 1000);
        if (records.some(isSame)) throw new Found();
        const last = records.at(-1)?.sequence;
        // A checkpoint that is written together with this entry is not there yet.
        if (last === undefined) break;
        seen = last;
      }
      return { kind: 'entry', body };
    }]);
    return true;
  } catch (error) {
    if (error instanceof Found) return false;
    throw error;
  }
}

/** Both kinds of record for the platform's reserved id go to one chain: two chains in one stream would each find the other damaged. */
const homeOf = (platformTenant: string | undefined) => (scope: LedgerScope): LedgerScope =>
  platformTenant !== undefined && !PlatformScope.is(scope) && tenantIdOf(scope) === platformTenant ? platformScope() : scope;

export function createAuditLedger(options: AuditLedgerOptions): AuditLedger {
  const { storage, platformLog } = options;
  const { signer, onCheckpointFailure, onIntegrityFailure } = bound(options);
  const { crypto, clock, hashAlgorithm, checkpointEvery, maxUnsigned } = settings(options);
  const writer = new ChainWriter({
    crypto,
    clock,
    signer,
    hashAlgorithm,
    checkpointEvery,
    maxUnsigned,
    onCheckpointFailure,
    onIntegrityFailure,
    pause: options.pause ?? randomPause(crypto),
  });
  const home = homeOf(options.platformTenant);
  const target = (scope: LedgerScope): Target => targetOf(storage, platformLog, home(scope));
  const verify = (to: Target, verifyOptions: LedgerVerifyOptions = {}): Promise<VerifiedLedger> => verifyStored(to, { signer, crypto, maxUnsigned }, verifyOptions);
  const receipts = { storage, signer, writer, crypto, now: () => clock.now() };

  const recovery = { writer, signer, crypto, hashAlgorithm, verify, now: () => isoTimestamp(clock) };

  const appendEntry = (to: Target, body: JsonObject) => writeEntry(writer, to, body);

  return Object.freeze<AuditLedger>({
    append: async (scope, entry) => appendEntry(home(scope) === scope ? tenantTarget(storage, scope) : target(scope), checkEntry(entry)),
    appendPlatform: async (scope, entry) => appendEntry(platformTarget(platformLog, scope), checkEntry(entry)),
    appendOnce: async (scope, entry, once) => writeOnce(writer, target(scope), checkEntry(entry), once),
    writeReceipt: async (scope, body) => writeReceipt(receipts, scope, tenantIdOf(scope), body),
    getReceipt: async (scope, receiptId) => readReceipt(receipts, scope, checkText(receiptId, 'receipt id')),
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
    verify: async (scope, verifyOptions = {}) => (await verify(target(scope), verifyOptions)).result,
    export(scope) {
      const to = target(scope);
      return bindTenantIterable(exportLines({ writer, signer, now: () => isoTimestamp(clock) }, to));
    },
    async purge(scope, { before, reason = 'retention' }) {
      const cutoff = checkTime(before, 'before');
      const to = target(scope);
      const { receiptIds, ...result } = await purgeChain({ writer, signer, crypto, verify, readAgain: (of, range, see) => readAgain(of, { signer, crypto, maxUnsigned }, range, see), now: () => isoTimestamp(clock) }, to, cutoff, checkText(reason, 'reason'));
      if (!PlatformScope.is(scope)) await forgetReceipts(storage, scope, receiptIds);
      return result;
    },
    damage: async (scope) => inspectLedger(recovery, target(scope)),
    recover: async (scope, { state, reason, approvedBy }) => recoverLedger(recovery, target(scope), { state, reason: checkText(reason, 'reason'), approvedBy: twoPeople(approvedBy) }),
    begin: async (scope, { reason, approvedBy }) => beginLedger(recovery, target(scope), { reason: checkText(reason, 'reason'), approvedBy: twoPeople(approvedBy) }),
    publicKeys: () => signer.publicKeys(),
    unreportedRefusals: () => writer.unreported,
  });
}
