/**
 * Offline verification of a parcel: every file is the one that was signed for, none is missing and
 * none was added. What a parcel holds of a ledger is checked too: a whole export as the ledger's
 * own verifier does it, and the records of an evidence pack by the links from one to the next.
 */
import { SIGNATURE_ALGORITHMS, canonicalJson, cryptoRegistry, isPlatformError, type CryptoRegistry, type JsonObject, type PublicKeyRecord, type SignatureAlgorithm } from '@ameen/kernel';
import { isPlainRecord } from '../format.js';
import { checkSignature, importVerifyKeys } from '../signer.js';
import { runsSaid } from '../said.js';
import { ExportVerifier } from '../verify-export.js';
import type { LedgerVerification } from '../verify.js';
import { MANIFEST, PARCEL_FORMAT, SIGNATURE, parcelMessage, type ParcelManifest, type ParcelSignature } from './seal.js';
import { isParcelPath, readTar } from './tar.js';

export type ParcelFindingCode = 'unreadable' | 'manifest_invalid' | 'signature_invalid' | 'file_changed' | 'file_missing' | 'file_added' | 'file_repeated' | 'records_broken' | 'ledger_invalid' | 'record_unknown';

export interface ParcelFinding {
  readonly code: ParcelFindingCode;
  readonly path?: string;
  readonly detail: string;
}

export interface ParcelVerification {
  readonly ok: boolean;
  /** What the parcel says about itself. Empty unless the signature of its list holds: nobody passes on what somebody wrote into it. */
  readonly kind: string;
  readonly tenantId: string;
  readonly madeAt: string;
  readonly about: JsonObject;
  readonly files: number;
  readonly findings: readonly ParcelFinding[];
  readonly notices: readonly string[];
  /** Of the ledger inside, where there is one. */
  readonly ledger?: LedgerVerification;
  /** The records of an evidence pack: how many, and the digest of each by its number, to hold them against an exported ledger. */
  readonly records: ReadonlyMap<number, string>;
}

export interface ParcelVerifierOptions {
  /** Public keys from a source the verifier trusts: what the operator published, not the parcel. */
  readonly trustedKeys?: readonly PublicKeyRecord[];
  /** Use the keys in the parcel. The result then shows only that it fits together, not who made it. */
  readonly trustEmbeddedKeys?: boolean;
  readonly requireAlgorithms?: readonly SignatureAlgorithm[];
  /** The ledger inside must reach at least this record. */
  readonly minSequence?: number;
  readonly crypto?: CryptoRegistry;
}

/** The value of a text that says one thing only: read and written again it is the same text. */
function readJson(bytes: Uint8Array): unknown {
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    const value: unknown = JSON.parse(text);
    return `${JSON.stringify(value, null, 2)}\n` === text ? value : undefined;
  } catch {
    return undefined;
  }
}

function manifestOf(value: unknown): ParcelManifest | undefined {
  if (!isPlainRecord(value) || Object.keys(value).sort().join() !== 'about,files,format,kind,madeAt,tenantId' || value['format'] !== PARCEL_FORMAT) return undefined;
  const { files, kind, tenantId, madeAt, about } = value;
  if ([kind, tenantId, madeAt].some((text) => typeof text !== 'string') || !isPlainRecord(about) || !Array.isArray(files)) return undefined;
  const sound = files.every((file) => isPlainRecord(file) && Object.keys(file).sort().join() === 'bytes,digest,path' && isParcelPath(file['path']) && Number.isSafeInteger(file['bytes']) && isPlainRecord(file['digest']));
  return sound && new Set(files.map(({ path }) => path as string)).size === files.length ? (value as unknown as ParcelManifest) : undefined;
}

/**
 * The links between the records of a pack: each names the digest of the one before it. Where the ledger holds no record
 * with some numbers, the pack has a line that names exactly them (`{ "missing": { "from", "through" } }`): the record
 * after it has the next number, and the digest it names is of a record that is not there. Without such a line a
 * number that is passed over is a fault. Whether a recovery accepted the loss is said by the pack's integrity.json.
 */
class Links {
  readonly records = new Map<number, string>();
  #last: { readonly sequence: number; readonly hash: string } | undefined;
  /** The last number a line said to be missing, while no record has followed it. */
  #missingThrough: number | undefined;

  /** What is wrong with a line that names missing numbers, or nothing. */
  #pass(missing: unknown): string | undefined {
    const { from, through } = (isPlainRecord(missing) ? missing : {}) as { readonly from?: unknown; readonly through?: unknown };
    const sound = Number.isSafeInteger(from) && Number.isSafeInteger(through) && (from as number) >= 1 && (from as number) <= (through as number);
    if (!sound || this.#missingThrough !== undefined || (this.#last !== undefined && from !== this.#last.sequence + 1)) return 'a line that names missing records does not fit where it stands';
    this.#missingThrough = through as number;
    return undefined;
  }

  /** What is wrong with a file of records, or nothing. */
  take(bytes: Uint8Array): string | undefined {
    for (const line of new TextDecoder().decode(bytes).split('\n').slice(0, -1)) {
      let record: unknown;
      try {
        record = JSON.parse(line);
      } catch {
        return 'a line is no record';
      }
      if (isPlainRecord(record) && record['missing'] !== undefined && record['sequence'] === undefined) {
        const wrong = this.#pass(record['missing']);
        if (wrong !== undefined) return wrong;
        continue;
      }
      if (!isPlainRecord(record) || !Number.isSafeInteger(record['sequence']) || !isPlainRecord(record['hash'])) return 'a line is no record';
      const [sequence, hash] = [record['sequence'] as number, canonicalJson(record['hash'])];
      if (this.#missingThrough !== undefined) {
        if (sequence !== this.#missingThrough + 1) return `record ${sequence} does not follow the records that are said to be missing through ${this.#missingThrough}`;
      } else if (this.#last && (sequence !== this.#last.sequence + 1 || canonicalJson(record['previous']) !== this.#last.hash)) return `record ${sequence} does not follow record ${this.#last.sequence}`;
      this.#missingThrough = undefined;
      this.#last = { sequence, hash };
      this.records.set(sequence, hash);
    }
    return undefined;
  }
}

/** Feeds the files of an export to the ledger's own verifier, line by line. */
class LedgerInside {
  readonly #verifier: ExportVerifier;
  #found = false;

  constructor(options: ParcelVerifierOptions) {
    this.#verifier = new ExportVerifier(options);
  }

  take(bytes: Uint8Array): void {
    this.#found = true;
    for (const line of new TextDecoder().decode(bytes).split('\n').slice(0, -1)) this.#verifier.line(line);
  }

  finish(): LedgerVerification | undefined {
    return this.#found ? this.#verifier.finish() : undefined;
  }
}

function checkSigned(manifest: ParcelManifest, value: unknown, options: ParcelVerifierOptions, crypto: CryptoRegistry): readonly string[] {
  const { signature, keys } = (isPlainRecord(value) ? value : {}) as unknown as ParcelSignature;
  const trusted = options.trustedKeys?.length ? options.trustedKeys : keys;
  const unverified = checkSignature(signature, parcelMessage(manifest), importVerifyKeys(crypto, trusted), { require: options.requireAlgorithms ?? [SIGNATURE_ALGORITHMS[0] as SignatureAlgorithm], crypto, at: manifest.madeAt });
  return [
    ...unverified.map((alg) => `a ${alg} signature is there and could not be checked by this runtime`),
    ...(options.trustedKeys?.length ? [] : ['the keys are the ones inside the parcel: this shows that it fits together, and not who made it']),
  ];
}

/** Reads a parcel from its first byte to its last, a file at a time. */
export async function verifyParcel(source: AsyncIterable<Uint8Array>, options: ParcelVerifierOptions): Promise<ParcelVerification> {
  const crypto = options.crypto ?? cryptoRegistry;
  if (!options.trustedKeys?.length && !options.trustEmbeddedKeys) throw new TypeError('give the trusted public keys, or say explicitly that the keys inside the parcel are to be used');
  const findings: ParcelFinding[] = [];
  const notices: string[] = [];
  const found = new Map<string, { readonly bytes: number; readonly digest: string }>();
  const special = new Map<string, unknown>();
  const [links, inside] = [new Links(), new LedgerInside(options)];
  try {
    for await (const { path, bytes } of readTar(source)) {
      if (found.has(path) || special.has(path)) findings.push({ code: 'file_repeated', path, detail: `${path} is there twice` });
      if (path === MANIFEST || path === SIGNATURE) {
        special.set(path, readJson(bytes));
        continue;
      }
      if (special.size > 0) findings.push({ code: 'file_added', path, detail: `${path} stands after the list of the files` });
      found.set(path, { bytes: bytes.byteLength, digest: canonicalJson(crypto.hash('sha-256', bytes)) });
      if (path.startsWith('ledger/')) inside.take(bytes);
      const broken = path.startsWith('records/') ? links.take(bytes) : undefined;
      if (broken) findings.push({ code: 'records_broken', path, detail: `${path}: ${broken}` });
    }
  } catch (error) {
    findings.push({ code: 'unreadable', detail: isPlatformError(error) ? error.message : 'the file cannot be read' });
  }
  const list = manifestOf(special.get(MANIFEST));
  let manifest: ParcelManifest | undefined;
  const ledger = inside.finish();
  if (!list) findings.push({ code: 'manifest_invalid', detail: 'the list of the files is missing or is not one' });
  else {
    try {
      notices.push(...checkSigned(list, special.get(SIGNATURE), options, crypto));
      manifest = list;
    } catch (error) {
      findings.push({ code: 'signature_invalid', detail: `the signature of the list does not hold: ${error instanceof Error ? error.message : 'it cannot be read'}` });
    }
  }
  if (manifest) {
    const listed = new Map(manifest.files.map((file) => [file.path, file]));
    for (const { path, bytes, digest } of manifest.files) {
      const one = found.get(path);
      if (!one) findings.push({ code: 'file_missing', path, detail: `${path} was signed for and is not there` });
      else if (one.bytes !== bytes || one.digest !== canonicalJson(digest)) findings.push({ code: 'file_changed', path, detail: `${path} is not the file that was signed for` });
    }
    for (const path of found.keys()) if (!listed.has(path)) findings.push({ code: 'file_added', path, detail: `${path} is not on the list that was signed` });
    if (ledger && ledger.ledger !== `tenant/${manifest.tenantId}`) findings.push({ code: 'ledger_invalid', detail: 'the ledger inside is of somebody else' });
  }
  if (ledger && !ledger.ok) findings.push({ code: 'ledger_invalid', detail: `the ledger inside does not verify: ${[...ledger.findings.map(({ detail }) => detail), ...runsSaid(ledger)].slice(0, 3).join('; ')}` });
  return { ok: findings.length === 0, kind: manifest?.kind ?? '', tenantId: manifest?.tenantId ?? '', madeAt: manifest?.madeAt ?? '', about: manifest?.about ?? {}, files: found.size, findings, notices, ...(ledger ? { ledger } : {}), records: links.records };
}

/** Holds the records of an evidence pack against a ledger that was exported and verified for itself. */
export function compareRecords(records: ReadonlyMap<number, string>, exported: Iterable<{ readonly sequence: number; readonly hash: unknown }>): readonly ParcelFinding[] {
  const left = new Map(records);
  const findings: ParcelFinding[] = [];
  for (const { sequence, hash } of exported) {
    const known = left.get(sequence);
    if (known === undefined) continue;
    left.delete(sequence);
    if (known !== canonicalJson(hash as JsonObject)) findings.push({ code: 'record_unknown', detail: `record ${sequence} is another one in the exported ledger` });
  }
  for (const sequence of [...left.keys()].slice(0, 5)) findings.push({ code: 'record_unknown', detail: `record ${sequence} is not in the exported ledger` });
  return findings;
}
