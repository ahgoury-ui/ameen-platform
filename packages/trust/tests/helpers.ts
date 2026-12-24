import assert from 'node:assert/strict';
import {
  PlatformError,
  createIdGenerator,
  createManualClock,
  cryptoRegistry,
  tenantScope,
  type ActorRef,
  type AuditEntry,
  type ErrorCode,
  type JsonObject,
  type ManualClock,
  type PublicKeyRecord,
  type ReceiptBody,
  type SigningKey,
  type TenantId,
  type TenantScope,
} from '@ameen/kernel';
import { LEDGER_STREAM, availableSigningAlgorithms, createLocalSigner, createTrust, recordDigest, type LedgerRecord, type LedgerSigner, type Trust, type TrustOptions } from '../src/index.js';
import { FakePlatformLog, FakeStorage, type StoredStream } from './fake-storage.js';

export const START = Date.parse('2026-12-24T08:00:00.000Z');
export const DAY = 86_400_000;
export const SHOP = 'demo-shop';
export const HOTEL = 'demo-hotel';
export const STAFF: ActorRef = { kind: 'staff', id: 'staff-1' };

export interface Fixture extends Trust {
  readonly storage: FakeStorage;
  readonly platformLog: FakePlatformLog;
  readonly clock: ManualClock;
  readonly signer: LedgerSigner;
  readonly keys: readonly PublicKeyRecord[];
  readonly shop: TenantScope;
  readonly hotel: TenantScope;
  /** The stored stream of a tenant's ledger: for damaging it. */
  stream(tenantId?: string): StoredStream;
}

/** One key per signing algorithm the runtime has: Ed25519, and ML-DSA-65 where present. */
export function signingKeys(kid = 'test-2026'): SigningKey[] {
  return availableSigningAlgorithms().map((alg) => cryptoRegistry.generateSigningKeyPair(alg, { kid }).privateKey);
}

export async function fixture(overrides: Partial<TrustOptions> & { storage?: FakeStorage; clock?: ManualClock } = {}): Promise<Fixture> {
  const clock = overrides.clock ?? createManualClock(START);
  const storage = overrides.storage ?? new FakeStorage(clock);
  const platformLog = new FakePlatformLog(storage);
  const signer = overrides.signer ?? createLocalSigner(signingKeys());
  let n = 0;
  const ids = createIdGenerator({ clock, randomBytes: (length) => new Uint8Array(length).fill((n += 1)) });
  const trust = createTrust({ checkpointEvery: 0, platformLog, ids, ...overrides, storage, clock, signer });
  return {
    ...trust,
    storage,
    platformLog,
    clock,
    signer,
    keys: await signer.publicKeys(),
    shop: tenantScope(SHOP),
    hotel: tenantScope(HOTEL),
    stream: (tenantId = SHOP) => storage.stream(tenantId, LEDGER_STREAM),
  };
}

export function entry(n: number, at = START): AuditEntry {
  return { type: 'policy.rules.changed', actor: STAFF, subject: `rules:${n}`, data: { n }, occurredAt: new Date(at).toISOString() };
}

export async function appendEntries(f: Fixture, scope: TenantScope, count: number, from = 1): Promise<void> {
  for (let n = from; n < from + count; n += 1) await f.ledger.append(scope, entry(n));
}

export async function exportText(f: Fixture, scope: TenantScope): Promise<string[]> {
  const lines: string[] = [];
  for await (const line of f.ledger.export(scope)) lines.push(line);
  return lines;
}

export const recordsOf = (lines: readonly string[]): LedgerRecord[] => lines.slice(1).map((line) => JSON.parse(line) as LedgerRecord);

/** A receipt of an action that ran after the customer confirmed it: every part a receipt can have. */
export function executedReceipt(id: string, tenantId = SHOP): ReceiptBody {
  const digest = (text: string) => cryptoRegistry.hash('sha-256', text);
  const at = new Date(START).toISOString();
  const customer: ActorRef = { kind: 'customer', id: 'cust-7' };
  return {
    id,
    schemaVersion: 1,
    tenantId: tenantId as TenantId,
    actor: { kind: 'agent', id: 'orders-agent', onBehalfOf: customer },
    sessionId: 'sess-1',
    turnId: 'turn-1',
    timings: { requestedAt: at, recordedAt: at, durationMs: 412 },
    requestedActionId: 'orders.cancel',
    argumentHash: digest('{"orderId":"o-1"}'),
    stage: 'execution',
    outcome: 'executed',
    action: { id: 'orders.cancel', version: '3', access: 'write', riskTier: 'medium' },
    policy: { version: 'rules-12', effect: 'confirm', reasons: [{ code: 'write_needs_confirmation', message: 'writes are confirmed' }], decidedAt: at },
    confirmation: { method: 'customer_confirmation', tokenHash: digest('token'), confirmedBy: customer, confirmedAt: at },
    execution: { kind: 'connector', target: 'orders-api/cancel', bindingSource: 'tenant', bindingVersion: '2', startedAt: at, finishedAt: at },
    resultHash: digest('{"cancelled":true}'),
  };
}

export async function rejectsWith(run: Promise<unknown> | (() => Promise<unknown>), code: ErrorCode, label = ''): Promise<PlatformError> {
  let caught: unknown;
  try {
    await (typeof run === 'function' ? run() : run);
  } catch (error) {
    caught = error;
  }
  assert.ok(caught instanceof PlatformError, `${label} expected a PlatformError with ${code}, got ${String(caught)}`);
  assert.equal(caught.code, code, label);
  return caught;
}

/**
 * What an attacker without the signing key can do to hide a change: link and hash every record
 * again from index `from` on, and rewrite each checkpoint's statement to fit, using only the public format.
 */
export function rehash(records: readonly LedgerRecord[], from: number): LedgerRecord[] {
  const out = records.map((record) => structuredClone(record));
  for (let index = Math.max(from, 0); index < out.length; index += 1) {
    const current = out[index] as LedgerRecord;
    const before = out[index - 1];
    const previous = before ? before.hash : current.previous;
    const restated = { ...current.body, statement: { ...(current.body['statement'] as object), hash: previous } } as unknown as JsonObject;
    const unhashed = { ...current, previous, body: current.kind === 'checkpoint' && before ? restated : current.body };
    out[index] = { ...unhashed, hash: recordDigest(cryptoRegistry, 'sha-256', unhashed) };
  }
  return out;
}
