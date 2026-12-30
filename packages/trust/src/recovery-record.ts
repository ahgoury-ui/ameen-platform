/**
 * The signed record of a recovery: how it is read, and which damage it accounts for. A recovery
 * does not repair a ledger. It says what was found, who decided, and that the ledger goes on.
 */
import { ErrorCodes, canonicalJson, isPlatformError, type CryptoRegistry, type Digest } from '@ameen/kernel';
import { readRecords, type ChainLog } from './chain-log.js';
import { isHashAlgorithm, isPlainRecord, recordDigest, recoveryMessage, sameDigest, type LedgerRecord, type RecoveryStatement } from './format.js';
import { checkOwnSignature, keysToCheck, type LedgerSigner } from './signer.js';

/** Damage that belongs to a record, which a recovery can accept. Everything else ends with the recovery itself, or cannot be recovered from. */
const ACCEPTABLE: readonly string[] = [
  'wrong_ledger', 'records_missing', 'hash_mismatch', 'broken_link', 'algorithm_refused', 'checkpoint_invalid', 'receipt_invalid', 'purge_invalid', 'unauthorised_gap', 'recovery_invalid',
];
/** Damage between two records: it is the same damage only while both are as they were found. */
const BETWEEN: readonly string[] = ['records_missing', 'broken_link'];

export const isAcceptable = (code: string): boolean => ACCEPTABLE.includes(code);

/** What a finding was made on: the record as it is stored, hash included, and for damage between two records also the one before. */
export function foundDigest(crypto: CryptoRegistry, code: string, record: LedgerRecord, before: LedgerRecord | undefined): Digest {
  return crypto.hash('sha-256', canonicalJson([record, BETWEEN.includes(code) ? (before ?? null) : null]));
}

const isDigest = (value: unknown): boolean => isPlainRecord(value) && typeof value['alg'] === 'string' && typeof value['value'] === 'string';

/** Whether these are runs a record at `sequence` can state: each of an acceptable kind, on records before it, tied to what was found. None is as good. */
export function soundRuns(runs: unknown, sequence: number): boolean {
  const whole = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
  if (runs === undefined) return true;
  return Array.isArray(runs) && (runs as unknown[]).every((run) => isPlainRecord(run) && isAcceptable(String(run['code'])) && whole(run['from']) && whole(run['through']) && whole(run['count']) && run['from'] <= run['through'] && run['through'] < sequence && run['count'] <= run['through'] - run['from'] + 1 && isDigest(run['found']));
}

/** The statement of a recovery record, when it fits the place it stands at. Its signature is not checked here. */
export function statementOf(record: LedgerRecord): RecoveryStatement | undefined {
  const statement = record.body['statement'];
  if (record.kind !== 'recovery' || !isPlainRecord(statement)) return undefined;
  const { ledger, sequence, hash, accepted, state, approvedBy } = statement;
  if (ledger !== record.ledger || sequence !== record.sequence - 1 || !isDigest(hash) || !sameDigest(hash as unknown as Digest, record.previous) || !isDigest(state)) return undefined;
  if (!Array.isArray(approvedBy) || new Set(approvedBy).size < 2 || !Array.isArray(accepted) || !Array.isArray(statement['noted'])) return undefined;
  const sound = (accepted as unknown[]).every((item) => isPlainRecord(item) && isAcceptable(String(item['code'])) && typeof item['sequence'] === 'number' && item['sequence'] < record.sequence && isDigest(item['found']));
  return sound && soundRuns(statement['runs'], record.sequence) ? (statement as unknown as RecoveryStatement) : undefined;
}

/** What the recovery at `sequence` was decided on, which no two recoveries share; undefined when none signed by this ledger's own signer stands there. */
export async function recoveryAt(log: ChainLog, ledger: string, sequence: number, deps: { readonly crypto: CryptoRegistry; readonly signer: LedgerSigner }): Promise<string | undefined> {
  const [record] = await readRecords(log, sequence - 1, 1);
  const statement = record && record.sequence === sequence && record.ledger === ledger ? statementOf(record) : undefined;
  if (!record || !statement || !isHashAlgorithm(record.hash.alg) || !sameDigest(recordDigest(deps.crypto, record.hash.alg, record), record.hash)) return undefined;
  try {
    checkOwnSignature(record.body['signature'] as never, recoveryMessage(statement), await keysToCheck(deps.signer, record.body['signature'], deps.crypto), deps.crypto, statement.recoveredAt);
    return statement.state.value;
  } catch (error) {
    // A signer whose keys cannot be had now says nothing about the record: that is not "no recovery stands there".
    if (isPlatformError(error) && error.code === ErrorCodes.UNAVAILABLE) throw error;
    return undefined;
  }
}
