/** What a verifier finds on the two ends of a ledger, once all of it was read. */
import { ErrorCodes, PlatformError, type Digest } from '@ameen/kernel';
import { isPlainRecord, sameDigest, type LedgerRecord } from './format.js';
import type { ChainExpectation, Finding } from './verify-types.js';

export const keyOf = (code: string, sequence: number): string => `${code}@${sequence}`;

/** Content that cannot be written as canonical JSON has no digest, so nothing found on it is accepted. */
export function digestOrNull(make: () => Digest): Digest | null {
  try {
    return make();
  } catch {
    return null;
  }
}

/** A ledger that does not start at record 1 must hold the signed purge that removed what came before. */
export function startFindings({ firstSequence, lastSequence }: ChainExpectation, first: LedgerRecord | undefined, anchor: Digest | undefined): Finding[] {
  if (!first) return lastSequence >= firstSequence || lastSequence > 0 ? [{ code: 'truncated', detail: `no record is present, but the ledger reaches record ${lastSequence}` }] : [];
  const findings: Finding[] = [];
  if (first.sequence < firstSequence) findings.push({ code: 'out_of_order', sequence: first.sequence, detail: `the ledger is stated to start at record ${firstSequence}` });
  if (first.sequence === 1) return findings;
  if (!anchor) findings.push({ code: 'unauthorised_gap', sequence: first.sequence, detail: `records 1 to ${first.sequence - 1} are missing and no signed purge accounts for them` });
  else if (!sameDigest(anchor, first.previous)) findings.push({ code: 'unauthorised_gap', sequence: first.sequence, detail: 'the first record does not continue from the record the signed purge names' });
  return findings;
}

export function endFindings({ lastSequence, head, witness }: ChainExpectation, first: LedgerRecord | undefined, last: LedgerRecord, seen: { readonly signedEnd: boolean; readonly witnessSeen: boolean }): Finding[] {
  const findings: Finding[] = [];
  const find = (code: Finding['code'], sequence: number, detail: string): void => void findings.push({ code, sequence, detail });
  if (last.sequence < lastSequence) find('truncated', last.sequence, `the ledger ends at record ${last.sequence}, but it reaches record ${lastSequence}`);
  if (last.sequence > lastSequence) find('out_of_order', last.sequence, `records beyond the stated end ${lastSequence} are present`);
  if (head && !sameDigest(head, last.hash)) find('head_mismatch', last.sequence, 'the last record is not the one the ledger is stated to end with');
  if (!seen.signedEnd) find('head_unsigned', last.sequence, 'the ledger does not end with a valid checkpoint, so its end is not signed for');
  if (witness && !seen.witnessSeen && first && first.sequence > witness.sequence) {
    find('witness_mismatch', first.sequence, `the checkpoint the ledger is remembered to have had, record ${witness.sequence}, is gone from its front`);
  }
  return findings;
}

/** The algorithms a signature carries. */
export function signatureAlgorithms(signature: unknown): readonly string[] {
  if (!isPlainRecord(signature)) return [];
  const parts = Array.isArray(signature['signatures']) ? (signature['signatures'] as unknown[]) : [signature];
  return parts.map((part) => (isPlainRecord(part) ? String(part['alg']) : ''));
}

/**
 * A key signs nothing behind a signature that was made after its validity ended: whoever holds a
 * key that was retired, and gives what they sign an earlier time, is found where a valid signature
 * of a later time stands before theirs. Only times that are signed for count. See decision 0118
 * for what this stops and what it does not. `until` is the end of the validity of the key that signed.
 */
export function inOrder(until: number, latest: { readonly moment: number; readonly sequence: number } | undefined, tolerance: number): void {
  if (latest && latest.moment - tolerance >= until) {
    throw new PlatformError(ErrorCodes.SIGNATURE_INVALID, `it is signed with a key whose validity ended at ${new Date(until).toISOString()}, and stands behind record ${latest.sequence}, which was signed at ${new Date(latest.moment).toISOString()}: a key signs nothing after its time`);
  }
}
