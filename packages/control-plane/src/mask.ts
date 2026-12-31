/**
 * What someone sees who may look at how the platform is used and not at whom it serves. Fields that
 * name a customer are masked whatever they hold; in every other text, what looks like personal data
 * is replaced by the name of its kind. Applied to the whole answer, so that a field nobody thought
 * of is not the one that gives a person away.
 */
import { detectPersonalData } from '@ameen/model-gateway';
import type { JsonValue } from '@ameen/kernel';

/** Members that name a customer or carry their words, wherever they stand. */
const PERSONAL_KEYS = new Set(['subjectId', 'customerId', 'sessionId', 'notes', 'args', 'data', 'text', 'summary', 'given']);
/** Members that hold identifiers and times of the platform, which the search for numbers would tear apart. */
const PLAIN_KEYS = new Set(['id', 'turnId', 'requestId', 'changeId', 'hash', 'previous', 'digest', 'kid', 'version', 'actionId', 'cursor', 'recordedAt', 'occurredAt', 'createdAt', 'expiresAt', 'startedAt', 'finishedAt', 'receivedAt', 'dueAt', 'closedAt', 'updatedAt', 'grantedAt', 'withdrawnAt', 'activatedAt', 'requestedAt', 'decidedAt', 'overdueSince', 'at', 'type', 'kind', 'ledger', 'status', 'state', 'purpose', 'since', 'endedAt', 'owedSince', 'run', 'turn', 'receipt', 'receipts']);
export const MASKED = '[masked]';
/** How an entry of the ledger that is about a session begins its subject. */
const SESSION = 'session:';

export function maskText(text: string): string {
  let out = '';
  let from = 0;
  for (const { start, end, kind } of detectPersonalData(text)) {
    out += `${text.slice(from, start)}[${kind.toLowerCase()}]`;
    from = end;
  }
  return out + text.slice(from);
}

const isCustomer = (value: object): boolean => (value as { kind?: unknown }).kind === 'customer' && 'id' in value;

function masked(key: string | undefined, value: JsonValue): JsonValue {
  if (value === null || typeof value === 'number' || typeof value === 'boolean') return key !== undefined && PERSONAL_KEYS.has(key) && value !== null ? MASKED : value;
  if (typeof value === 'string') {
    if (key !== undefined && PERSONAL_KEYS.has(key)) return MASKED;
    // One name for all that was said in a conversation tells what one customer did.
    if (value.startsWith(SESSION)) return `${SESSION}${MASKED}`;
    return key !== undefined && PLAIN_KEYS.has(key) ? value : maskText(value);
  }
  if (Array.isArray(value)) return key !== undefined && PERSONAL_KEYS.has(key) ? [MASKED] : value.map((item) => masked(key, item as JsonValue));
  // A digest, a signature or a key names nobody, and the search for numbers would find some in it.
  if ('alg' in value || 'signatures' in value) return value;
  const customer = isCustomer(value);
  // The content of a ledger entry is what an auditor reads: it is searched, and only the members that name a person go.
  const whole = key !== undefined && PERSONAL_KEYS.has(key) && key !== 'data';
  if (whole) return MASKED;
  return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, customer && name === 'id' ? MASKED : masked(name === 'data' && typeof item === 'object' ? undefined : name, item as JsonValue)]));
}

export const maskAnswer = (answer: JsonValue): JsonValue => masked(undefined, answer);
