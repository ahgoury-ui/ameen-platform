/**
 * A parcel: files that go out together, with a signed list of them. The list comes last, because
 * only then every digest is known, and so nothing has to be kept in memory: whoever gets a parcel
 * that ends before its list has no parcel. See docs/decisions/0115-signed-parcels.md.
 */
import { canonicalJson, type CryptoRegistry, type Digest, type JsonObject, type PublicKeyRecord } from '@ameen/kernel';
import type { LedgerSignature } from '../format.js';
import type { LedgerSigner } from '../signer.js';
import { TarRefused, tarEnd, tarFile, type TarFile } from './tar.js';

export const PARCEL_FORMAT = 'ameen.parcel-v1';
export const MANIFEST = 'manifest.json';
export const SIGNATURE = 'signature.json';

export interface ParcelFile {
  readonly path: string;
  readonly bytes: number;
  readonly digest: Digest;
}

export interface ParcelHead {
  /** What it is, such as `evidence` or `tenant-archive`. */
  readonly kind: string;
  readonly tenantId: string;
  readonly madeAt: string;
  /** What it says about itself: the framework, the period, what was left out. */
  readonly about: JsonObject;
}

export interface ParcelManifest extends ParcelHead {
  readonly format: typeof PARCEL_FORMAT;
  readonly files: readonly ParcelFile[];
}

export interface ParcelSignature {
  readonly signature: LedgerSignature;
  /** For whoever only wants to see that the parcel fits together. Who made it is shown by keys from elsewhere. */
  readonly keys: readonly PublicKeyRecord[];
}

export const parcelMessage = (manifest: ParcelManifest): string => `${PARCEL_FORMAT}\n${canonicalJson(manifest)}`;
export const jsonBytes = (value: unknown): Uint8Array => new TextEncoder().encode(`${JSON.stringify(value, null, 2)}\n`);

export interface SealOptions {
  readonly crypto: CryptoRegistry;
  readonly signer: LedgerSigner;
  /** Known only when the last file was made. */
  readonly head: () => ParcelHead;
  /** Called with the digest of what is signed, before the list goes out. When it rejects, there is no parcel: what is not on record is not given out. */
  readonly record: (sealed: { readonly digest: string; readonly files: number; readonly bytes: number }) => Promise<void>;
}

export async function* sealParcel(files: AsyncIterable<TarFile>, { crypto, signer, head, record }: SealOptions): AsyncGenerator<Uint8Array> {
  const listed: ParcelFile[] = [];
  const seen = new Set([MANIFEST, SIGNATURE]);
  for await (const file of files) {
    if (seen.has(file.path)) throw new TarRefused(`two files are called ${file.path}`);
    seen.add(file.path);
    listed.push({ path: file.path, bytes: file.bytes.byteLength, digest: crypto.hash('sha-256', file.bytes) });
    yield* tarFile(file);
  }
  const manifest: ParcelManifest = { format: PARCEL_FORMAT, ...head(), files: listed };
  const message = parcelMessage(manifest);
  const signature: ParcelSignature = { signature: await signer.sign(message, manifest.madeAt), keys: await signer.publicKeys() };
  await record({ digest: crypto.formatDigest(crypto.hash('sha-256', message)), files: listed.length, bytes: listed.reduce((sum, { bytes }) => sum + bytes, 0) });
  yield* tarFile({ path: MANIFEST, bytes: jsonBytes(manifest) });
  yield* tarFile({ path: SIGNATURE, bytes: jsonBytes(signature) });
  yield tarEnd();
}

/** Lines of JSON in files of a bounded length: `records/000001.jsonl`, `records/000002.jsonl`. */
export async function* jsonLines(directory: string, items: AsyncIterable<unknown> | Iterable<unknown>, options: { readonly most?: number; readonly line?: (item: unknown) => string } = {}): AsyncGenerator<TarFile> {
  const { most = 4 * 1024 * 1024, line = JSON.stringify } = options;
  let lines: string[] = [];
  let length = 0;
  let count = 0;
  const flush = (): TarFile => {
    const bytes = new TextEncoder().encode(lines.join(''));
    [lines, length] = [[], 0];
    return { path: `${directory}/${String((count += 1)).padStart(6, '0')}.jsonl`, bytes };
  };
  for await (const item of items) {
    const text = `${line(item)}\n`;
    if (length > 0 && length + text.length > most) yield flush();
    lines.push(text);
    length += text.length;
  }
  if (length > 0) yield flush();
}
