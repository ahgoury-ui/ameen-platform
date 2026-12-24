/** Checks of what callers hand to trust. Anything that does not fit is refused, never repaired. */
import { ErrorCodes, PlatformError, type ActorKind, type ActorRef, type AuditEntry, type IsoTimestamp, type JsonObject, type ReceiptBody, type ReceiptStage } from '@ameen/kernel';
import { isPlainRecord } from './format.js';

const ACTOR_KINDS: readonly ActorKind[] = ['customer', 'staff', 'agent', 'external_agent', 'service', 'system'];
const STAGES: readonly ReceiptStage[] = ['token', 'resolution', 'validation', 'precondition', 'policy', 'confirmation', 'binding', 'execution'];
const TYPE_PATTERN = /^[a-z][a-z0-9_]*(\.[a-z0-9_]+){0,7}$/;
const NAME_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const ISO_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/;

export function invalid(detail: string): PlatformError {
  return new PlatformError(ErrorCodes.VALIDATION_FAILED, detail);
}

export function checkText(value: unknown, label: string, max = 256): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > max || !value.isWellFormed()) throw invalid(`${label} must be a text of 1 to ${max} characters`);
  return value;
}

/** A short lowercase name: a purpose, a retention target, a source. Safe inside a storage key. */
export function checkName(value: unknown, label: string): string {
  if (typeof value !== 'string' || !NAME_PATTERN.test(value)) throw invalid(`${label} must be 1 to 64 lowercase letters, digits, dots, hyphens or underscores`);
  return value;
}

/** Milliseconds of a timestamp that names its zone. */
export function checkTime(value: unknown, label: string): number {
  const ms = typeof value === 'string' && ISO_PATTERN.test(value) ? Date.parse(value) : Number.NaN;
  if (!Number.isFinite(ms)) throw invalid(`${label} must be a timestamp with a zone, such as 2026-12-24T10:00:00.000Z`);
  return ms;
}

export function iso(ms: number): IsoTimestamp {
  return new Date(ms).toISOString();
}

export function checkActor(value: unknown, label = 'actor'): ActorRef {
  if (!isPlainRecord(value) || !ACTOR_KINDS.includes(value['kind'] as ActorKind)) throw invalid(`${label} must name a kind of actor`);
  const actor = { kind: value['kind'] as ActorKind, id: checkText(value['id'], `${label} id`) };
  const behalf = value['onBehalfOf'];
  if (behalf === undefined) return actor;
  if (!isPlainRecord(behalf) || !ACTOR_KINDS.includes(behalf['kind'] as ActorKind)) throw invalid(`${label} acts for someone who is not named properly`);
  return { ...actor, onBehalfOf: { kind: behalf['kind'] as ActorKind, id: checkText(behalf['id'], `${label} principal id`) } };
}

/** The entry as it is stored: exactly the fields of the contract. */
export function checkEntry(entry: AuditEntry): JsonObject {
  if (!isPlainRecord(entry)) throw invalid('an audit entry must be an object');
  if (typeof entry.type !== 'string' || entry.type.length > 128 || !TYPE_PATTERN.test(entry.type)) throw invalid('an entry type is a dotted lowercase name, such as policy.rules.changed');
  if (!isPlainRecord(entry.data)) throw invalid('entry data must be an object');
  checkTime(entry.occurredAt, 'occurredAt');
  return {
    type: entry.type,
    actor: checkActor(entry.actor) as unknown as JsonObject,
    subject: checkText(entry.subject, 'subject', 512),
    data: entry.data,
    occurredAt: entry.occurredAt,
  };
}

/** What can be checked of a receipt body without the action catalogue: that it is this tenant's, has an id and a known stage, and is not already signed. */
export function checkReceiptBody(body: ReceiptBody, tenantId: string): string {
  if (!isPlainRecord(body)) throw invalid('a receipt body must be an object');
  if (body.tenantId !== tenantId) throw new PlatformError(ErrorCodes.TENANT_SCOPE_VIOLATION, 'a receipt can only be written to the ledger of the tenant it names');
  if (body.schemaVersion !== 1) throw invalid('unknown receipt schema version');
  if (!STAGES.includes(body.stage)) throw invalid('unknown receipt stage');
  if ('signature' in body) throw invalid('a receipt body is unsigned; the ledger signs it');
  checkActor(body.actor);
  return checkText(body.id, 'receipt id');
}
