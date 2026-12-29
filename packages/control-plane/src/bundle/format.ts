/**
 * A tenant's configuration as one signed file. Nothing of its content is read before the file is
 * known to be of this format, signed by this platform, for this tenant and unchanged. It holds no
 * secret, no API key, no customer data and no conversation: what it names of a secret is where the
 * secret is kept. See decision 0062.
 */
import { ErrorCodes, PlatformError, canonicalJson, type JsonObject, type JsonValue } from '@ameen/kernel';
import { checkSignature, importVerifyKeys, type LedgerSignature } from '@ameen/trust';
import type { ControlPlaneDeps } from '../deps.js';
import { assertPlain } from '../input.js';
import { digestText } from '../kinds.js';

export const BUNDLE_FORMAT = 'ameen.tenant-bundle-v1';
/** The longest canonical form of a bundle. Stored as one document, which may have up to 4 MiB. */
export const MAX_BUNDLE_CHARS = 2 * 1024 * 1024;

/** The parts of a tenant's configuration, by name. Each is what `collect` of its part returns. */
export type BundleContent = Readonly<Record<string, JsonValue>>;

export interface BundleManifest {
  readonly tenantId: string;
  readonly exportedAt: string;
  /** Digest of the canonical JSON of the content. */
  readonly content: string;
}

export interface Bundle {
  readonly format: typeof BUNDLE_FORMAT;
  readonly manifest: BundleManifest;
  readonly content: BundleContent;
  readonly signature: LedgerSignature;
}

export type RefusalReason = 'too_large' | 'not_a_bundle' | 'other_format' | 'signature_invalid' | 'other_tenant' | 'content_changed';

/** A bundle that is not taken. The reason goes into the record of the refusal. */
export class BundleRefused extends PlatformError {
  readonly reason: RefusalReason;
  constructor(reason: RefusalReason) {
    super(ErrorCodes.VALIDATION_FAILED, `control plane: the bundle is refused: ${reason}`, { details: { reason } });
    this.reason = reason;
  }
}

const messageOf = (manifest: BundleManifest): string => `${BUNDLE_FORMAT}\n${canonicalJson(manifest)}`;
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const hasExactly = (value: Record<string, unknown>, ...keys: string[]): boolean => Object.keys(value).sort().join() === keys.sort().join();

export async function sealBundle({ signer, crypto }: ControlPlaneDeps, tenantId: string, exportedAt: string, content: BundleContent): Promise<Bundle> {
  const manifest: BundleManifest = { tenantId, exportedAt, content: digestText({ crypto }, content) };
  return { format: BUNDLE_FORMAT, manifest, content, signature: await signer.sign(messageOf(manifest), manifest.exportedAt) };
}

/** The bundle, or `BundleRefused`. The order of the checks is the order in which each makes the next one safe. */
export async function openBundle({ signer, crypto }: ControlPlaneDeps, value: unknown, tenantId: string): Promise<Bundle> {
  if (!isObject(value)) throw new BundleRefused('not_a_bundle');
  let size = 0;
  try {
    assertPlain(value);
    size = canonicalJson(value).length;
  } catch {
    throw new BundleRefused('not_a_bundle');
  }
  if (size > MAX_BUNDLE_CHARS) throw new BundleRefused('too_large');
  if (value['format'] !== BUNDLE_FORMAT) throw new BundleRefused('other_format');
  const { manifest, signature, content } = value;
  if (!hasExactly(value, 'format', 'manifest', 'content', 'signature') || !isObject(manifest) || !hasExactly(manifest, 'tenantId', 'exportedAt', 'content') || Object.values(manifest).some((item) => typeof item !== 'string') || !isObject(content)) throw new BundleRefused('not_a_bundle');
  const stated = manifest as unknown as BundleManifest;
  try {
    checkSignature(signature as LedgerSignature, messageOf(stated), importVerifyKeys(crypto, await signer.publicKeys()), { require: ['ed25519'], crypto, at: stated.exportedAt });
  } catch (error) {
    // Keys that cannot be had now say nothing about the bundle.
    if (error instanceof PlatformError && error.code === ErrorCodes.UNAVAILABLE) throw error;
    throw new BundleRefused('signature_invalid');
  }
  if (stated.tenantId !== tenantId) throw new BundleRefused('other_tenant');
  if (digestText({ crypto }, content) !== stated.content) throw new BundleRefused('content_changed');
  return { format: BUNDLE_FORMAT, manifest: stated, content: content as BundleContent, signature: signature as LedgerSignature };
}

export const asJson = (value: unknown): JsonObject => JSON.parse(JSON.stringify(value)) as JsonObject;
