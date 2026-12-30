/**
 * Offline verification of an exported ledger: a text of JSON lines, the signed header first and
 * then one record per line. See docs/guides/trust.md for the format and what a result means.
 */
import {
  ErrorCodes,
  PlatformError,
  cryptoRegistry,
  isPlatformError,
  type PublicKeyRecord,
  type VerifyKey,
} from '@ameen/kernel';
import { EXPORT_FORMAT, exportLine, isPlainRecord, manifestMessage, type ExportHeader, type ExportManifest, type LedgerSignature } from './format.js';
import { checkSignature, importVerifyKeys } from './signer.js';
import { ChainVerifier, type Finding, type LedgerVerification, type VerifierOptions } from './verify.js';

export interface ExportVerifierOptions extends Omit<VerifierOptions, 'trustedKeys' | 'requireSignedHead'> {
  /** Public keys from a source the verifier trusts: the operator's published keys, not the export. */
  readonly trustedKeys?: readonly PublicKeyRecord[];
  /**
   * Use the keys inside the export when no trusted keys are given. The result then proves only that
   * the export is consistent with itself, not who made it; the report says so.
   */
  readonly trustEmbeddedKeys?: boolean;
  /** The ledger the export must be of, such as `tenant/demo-shop`. */
  readonly expectLedger?: string;
  /** The export must reach at least this record: guards against an older, shorter export being presented. */
  readonly minSequence?: number;
}

const HEADER_FIELDS = ['format', 'keys', 'manifest', 'signature'];
const MANIFEST_FIELDS = ['exportedAt', 'firstSequence', 'head', 'lastSequence', 'ledger'];

const hasExactly = (value: Record<string, unknown>, fields: readonly string[]): boolean => Object.keys(value).sort().join() === fields.join();

/**
 * The value a line holds, when the line is exactly what the exporter writes for that value, or
 * the same with U+2028 and U+2029 not escaped. Anything else is refused: JSON that repeats a key,
 * for one, reads as its last value here and may read as its first elsewhere, so a line must not be
 * able to say two things.
 */
function readLine(text: string): unknown {
  const line = text.endsWith('\r') ? text.slice(0, -1) : text;
  try {
    const value: unknown = JSON.parse(line);
    return exportLine(value) === line || JSON.stringify(value) === line ? value : undefined;
  } catch {
    return undefined;
  }
}

function readManifest(value: unknown): ExportManifest | undefined {
  if (!isPlainRecord(value) || !hasExactly(value, MANIFEST_FIELDS)) return undefined;
  const { ledger, firstSequence, lastSequence, head, exportedAt } = value;
  const whole = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 1;
  if (typeof ledger !== 'string' || !whole(firstSequence) || !whole(lastSequence) || lastSequence < firstSequence) return undefined;
  if (!isPlainRecord(head) || typeof head['alg'] !== 'string' || typeof head['value'] !== 'string' || typeof exportedAt !== 'string') return undefined;
  return value as unknown as ExportManifest;
}

function readHeader(line: string): ExportHeader | undefined {
  const value = readLine(line);
  if (!isPlainRecord(value) || !hasExactly(value, HEADER_FIELDS)) return undefined;
  if (value['format'] !== EXPORT_FORMAT || !Array.isArray(value['keys']) || !readManifest(value['manifest'])) return undefined;
  return value as unknown as ExportHeader;
}

function failed(detail: string): LedgerVerification {
  const findings: Finding[] = [{ code: 'manifest_invalid', detail }];
  return { ok: false, ledger: '', firstSequence: 0, lastSequence: 0, records: 0, checkpoints: 0, receipts: 0, purges: 0, recoveries: 0, checkpointedThrough: 0, findings, accepted: [], notices: [] };
}

/** Takes the lines of an export one at a time, so a large export never has to be in memory at once. */
export class ExportVerifier {
  readonly #options: ExportVerifierOptions;
  readonly #extra: Finding[] = [];
  readonly #notices: string[] = [];
  #chain: ChainVerifier | undefined;
  #unusable: string | undefined;
  #lines = 0;

  constructor(options: ExportVerifierOptions) {
    if (!options.trustedKeys?.length && !options.trustEmbeddedKeys) {
      throw new PlatformError(ErrorCodes.VALIDATION_FAILED, 'give the trusted public keys, or say explicitly that the keys inside the export are to be used');
    }
    this.#options = options;
  }

  #start(line: string): void {
    const header = readHeader(line);
    if (!header) {
      this.#unusable = `the first line is not the header of a ${EXPORT_FORMAT} export as the exporter writes it`;
      return;
    }
    const { manifest } = header;
    const options = this.#options;
    const embedded = !options.trustedKeys?.length;
    if (embedded) this.#notices.push('signatures were checked against the keys inside the export: this shows that the export is consistent, not who made it');
    const crypto = options.crypto ?? cryptoRegistry;
    const trustedKeys = embedded ? header.keys : (options.trustedKeys as readonly PublicKeyRecord[]);
    let keys: VerifyKey[];
    try {
      keys = importVerifyKeys(crypto, trustedKeys);
    } catch (error) {
      // Keys the caller vouches for must be usable; keys that came with the export are untrusted input.
      if (!embedded) throw error;
      this.#unusable = 'the keys inside the export cannot be used';
      return;
    }
    try {
      checkSignature(header.signature as LedgerSignature, manifestMessage(manifest), keys, { require: options.requireAlgorithms ?? ['ed25519'], crypto, at: manifest.exportedAt });
    } catch (error) {
      const reason = isPlatformError(error) ? `${error.code}: ${error.message}` : 'the signature could not be read';
      this.#extra.push({ code: 'manifest_invalid', detail: `the export's own statement of what it holds is not validly signed: ${reason}` });
    }
    if (options.expectLedger !== undefined && manifest.ledger !== options.expectLedger) {
      this.#extra.push({ code: 'wrong_ledger', detail: `the export is of ${manifest.ledger}, not of ${options.expectLedger}` });
    }
    if (options.minSequence !== undefined && manifest.lastSequence < options.minSequence) {
      this.#extra.push({ code: 'truncated', detail: `the export ends at record ${manifest.lastSequence}, before the expected record ${options.minSequence}` });
    }
    this.#chain = new ChainVerifier({ ...manifest }, { ...options, trustedKeys, requireSignedHead: true });
  }

  /** One line of the export, in order: the text between two line feeds. Empty lines are ignored, and so is a carriage return before the line feed. */
  line(text: string): void {
    if (text.trim() === '' || this.#unusable !== undefined) return;
    this.#lines += 1;
    if (this.#lines === 1) return this.#start(text);
    const value = readLine(text);
    if (value === undefined) this.#chain?.refuse('a line is not a record as the exporter writes it');
    else this.#chain?.add(value);
  }

  finish(): LedgerVerification {
    if (this.#lines === 0) return failed('the export is empty');
    if (this.#unusable !== undefined || !this.#chain) return failed(this.#unusable ?? 'the export has no header');
    const result = this.#chain.finish();
    const findings = [...this.#extra, ...result.findings];
    // What the chain found counts also where none of it is listed one by one: the runs say it then.
    return { ...result, ok: result.ok && this.#extra.length === 0, findings, notices: [...this.#notices, ...result.notices] };
  }
}

/** Verifies a whole export held in memory. */
export function verifyLedgerExport(text: string | Iterable<string>, options: ExportVerifierOptions): LedgerVerification {
  const verifier = new ExportVerifier(options);
  for (const line of typeof text === 'string' ? text.split('\n') : text) verifier.line(line);
  return verifier.finish();
}
