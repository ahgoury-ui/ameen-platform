import type { ActorRef, IsoTimestamp } from '../contracts/common.js';
import type { Receipt, ReceiptBody } from '../contracts/receipt.js';
import type { Digest } from '../crypto/values.js';
import type { JsonObject } from '../json.js';
import type { PlatformScope, TenantScope } from '../tenant/scope.js';

/** Something that happened and must be provable later. `data` holds identifiers and hashes, not personal data. */
export interface AuditEntry {
  /** Dotted event name, such as `policy.rules.changed`. */
  readonly type: string;
  readonly actor: ActorRef;
  /** What it happened to, such as `binding:orders.cancel`. */
  readonly subject: string;
  readonly data: JsonObject;
  readonly occurredAt: IsoTimestamp;
}

/** Where an entry sits in its ledger. */
export interface AuditRecordRef {
  readonly sequence: number;
  readonly hash: Digest;
}

/**
 * The append-only record of actions and changes. Other modules write through it; reading,
 * checkpoints, export and verification are the trust module's own interface.
 * A write that fails rejects: the caller must then refuse the operation it was recording.
 */
export interface AuditLedgerPort {
  /** Appends to the tenant's ledger. */
  append(scope: TenantScope, entry: AuditEntry): Promise<AuditRecordRef>;
  /** Signs the receipt, appends it to the tenant's ledger and returns it. */
  writeReceipt(scope: TenantScope, body: ReceiptBody): Promise<Receipt>;
  getReceipt(scope: TenantScope, receiptId: string): Promise<Receipt | undefined>;
  /** For events that have no tenant, such as a request with an unknown credential. */
  appendPlatform(scope: PlatformScope, entry: AuditEntry): Promise<AuditRecordRef>;
}

export interface ConsentQuery {
  /** The person whose consent is asked about. */
  readonly subjectId: string;
  /** What the data would be used for, as named in the tenant's consent texts. */
  readonly purpose: string;
}

export type ConsentStatus =
  | { readonly granted: true; readonly version: string; readonly grantedAt: IsoTimestamp }
  | { readonly granted: false; readonly reason: 'never_given' | 'withdrawn' | 'outdated_version' };

/** Looks consent up. Recording and withdrawing consent is the trust module's own interface. */
export interface ConsentPort {
  check(scope: TenantScope, query: ConsentQuery): Promise<ConsentStatus>;
}
