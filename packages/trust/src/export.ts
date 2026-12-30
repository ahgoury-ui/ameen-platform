/**
 * Export of one ledger as JSON lines: a signed header, then every retained record, oldest first.
 * The export ends with a checkpoint, so nothing in it is unsigned, and the header states the first
 * and last record, so a file that was cut short does not verify.
 */
import { ErrorCodes, PlatformError, type IsoTimestamp } from '@ameen/kernel';
import { readRecords, type ChainWriter, type Target } from './chain.js';
import { EXPORT_FORMAT, exportLine, manifestMessage, type ExportHeader, type ExportManifest } from './format.js';
import type { LedgerSigner } from './signer.js';

export interface ExportDeps {
  readonly writer: ChainWriter;
  readonly signer: LedgerSigner;
  readonly now: () => IsoTimestamp;
}

const PAGE = 500;
const ATTEMPTS = 4;

export async function* exportLines({ writer, signer, now }: ExportDeps, target: Target): AsyncGenerator<string> {
  const { ledger, log } = target;
  const { end, firstRetained } = await writer.exclusive(ledger, async () => {
    for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
      // Another node may have written since this one last looked: an export covers everything stored now.
      const head = await writer.currentHead(target);
      const checkpoint = head.kind === 'checkpoint' ? head : await writer.checkpoint(target);
      // One read gives the start and the end together. A purge adds records before it removes any:
      // while the end is still this checkpoint, the start is the one that belongs to it.
      const bounds = await log.bounds();
      if (bounds.last === checkpoint.sequence) return { end: checkpoint, firstRetained: bounds.firstRetained };
    }
    throw new PlatformError(ErrorCodes.CONFLICT, 'the ledger kept changing while its export was prepared; export it again');
  });
  const manifest: ExportManifest = { ledger, firstSequence: firstRetained, lastSequence: end.sequence, head: end.hash, exportedAt: now() };
  const header: ExportHeader = { format: EXPORT_FORMAT, manifest, signature: await signer.sign(manifestMessage(manifest)), keys: await signer.publicKeys() };
  yield exportLine(header);
  let after = firstRetained - 1;
  while (after < end.sequence) {
    const records = await readRecords(log, after, Math.min(PAGE, end.sequence - after));
    if (records.length === 0) throw new PlatformError(ErrorCodes.INTEGRITY_FAILED, `the stored ledger ends at record ${after}, before its checkpoint`);
    for (const record of records) {
      // Behind a gap a page reaches past the checkpoint: what was appended since is no part of this export.
      if (record.sequence > end.sequence) return;
      // Records vanish from the front when a purge runs meanwhile: the header would no longer be true.
      // A gap in a ledger whose start did not move is damage: it is exported as it is, for the verifier to judge.
      if (record.sequence !== after + 1 && (await log.bounds()).firstRetained !== firstRetained) throw new PlatformError(ErrorCodes.CONFLICT, 'the ledger changed while it was exported; export it again');
      yield exportLine(record);
      after = record.sequence;
    }
  }
}
