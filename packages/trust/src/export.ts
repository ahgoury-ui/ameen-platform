/**
 * Export of one ledger as JSON lines: a signed header, then every retained record, oldest first.
 * The export ends with a checkpoint, so nothing in it is unsigned, and the header states the first
 * and last record, so a file that was cut short does not verify.
 */
import { ErrorCodes, PlatformError, type IsoTimestamp } from '@ameen/kernel';
import { readRecords, type ChainWriter, type Target } from './chain.js';
import { EXPORT_FORMAT, manifestMessage, type ExportHeader, type ExportManifest } from './format.js';
import type { LedgerSigner } from './signer.js';

export interface ExportDeps {
  readonly writer: ChainWriter;
  readonly signer: LedgerSigner;
  readonly now: () => IsoTimestamp;
}

const PAGE = 500;

export async function* exportLines({ writer, signer, now }: ExportDeps, target: Target): AsyncGenerator<string> {
  const { ledger, log } = target;
  const end = await writer.exclusive(ledger, async () => {
    // Another node may have written since this one last looked: an export covers everything stored now.
    const head = await writer.currentHead(target);
    return head.kind === 'checkpoint' ? head : writer.checkpoint(target);
  });
  const { firstRetained } = await log.bounds();
  const manifest: ExportManifest = { ledger, firstSequence: firstRetained, lastSequence: end.sequence, head: end.hash, exportedAt: now() };
  const header: ExportHeader = { format: EXPORT_FORMAT, manifest, signature: await signer.sign(manifestMessage(manifest)), keys: await signer.publicKeys() };
  yield JSON.stringify(header);
  let after = firstRetained - 1;
  while (after < end.sequence) {
    const records = await readRecords(log, after, Math.min(PAGE, end.sequence - after));
    if (records.length === 0) throw new PlatformError(ErrorCodes.INTEGRITY_FAILED, `the stored ledger ends at record ${after}, before its checkpoint`);
    for (const record of records) {
      // Records vanish from the front when a purge runs meanwhile: the header would no longer be true.
      if (record.sequence !== after + 1) throw new PlatformError(ErrorCodes.CONFLICT, 'the ledger changed while it was exported; export it again');
      yield JSON.stringify(record);
      after = record.sequence;
    }
  }
}
