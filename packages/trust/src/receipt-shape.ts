/**
 * The shape of a receipt body, checked where it is written. The kernel type says which fields each
 * stage has; a caller that goes around the type must not get anything else signed and stored: a
 * ledger cannot erase a single record, so a field outside the contract (the raw arguments of an
 * action, say) would stay for as long as the ledger is kept.
 */
import { ErrorCodes, PlatformError, type ActorKind, type CryptoRegistry, type JsonObject, type JsonValue, type ReceiptBody } from '@ameen/kernel';
import { ACTOR_KINDS, checkText, checkTime, invalid } from './checks.js';
import { isPlainRecord } from './format.js';

type Fields = Record<string, unknown>;
type Check = (value: unknown, label: string) => void;

interface Shape {
  /** Fields this stage and outcome must have, besides those every receipt has. */
  readonly required: readonly string[];
  readonly optional?: readonly string[];
  /** The decision the receipt must carry, when it carries one. */
  readonly effects?: readonly string[];
}

const BASE = ['id', 'schemaVersion', 'tenantId', 'actor', 'sessionId', 'turnId', 'timings', 'stage', 'outcome'];
const BASE_OPTIONAL = ['idempotencyKey', 'continues'];
const REQUEST = ['requestedActionId', 'argumentHash'];
const PROOF = ['confirmation', 'mandate'];
const AUTHORISED = ['allow', 'confirm'];

/** By `stage/outcome`: the table of the kernel's `ReceiptBody`. */
const SHAPES: Readonly<Record<string, Shape>> = {
  'token/refused': { required: ['tokenHash', 'errorCode'] },
  'resolution/refused': { required: [...REQUEST, 'errorCode'] },
  'validation/refused': { required: [...REQUEST, 'action', 'errorCode'] },
  'precondition/refused': { required: [...REQUEST, 'action', 'errorCode'] },
  'policy/refused': { required: [...REQUEST, 'action', 'policy', 'errorCode'], effects: ['deny'] },
  'policy/awaiting_confirmation': { required: [...REQUEST, 'action', 'policy', 'tokenHash'], effects: ['confirm'] },
  'policy/step_up_required': { required: [...REQUEST, 'action', 'policy'], effects: ['step_up'] },
  'policy/escalated': { required: [...REQUEST, 'action', 'policy'], effects: ['escalate'] },
  'confirmation/refused': { required: [...REQUEST, 'action', 'policy', 'tokenHash', 'errorCode'], effects: ['confirm'] },
  'confirmation/declined': { required: [...REQUEST, 'action', 'policy', 'tokenHash'], effects: ['confirm'] },
  'binding/refused': { required: [...REQUEST, 'action', 'policy', 'errorCode'], optional: PROOF, effects: AUTHORISED },
  'execution/executed': { required: [...REQUEST, 'action', 'policy', 'execution', 'resultHash'], optional: PROOF, effects: AUTHORISED },
  'execution/failed': { required: [...REQUEST, 'action', 'policy', 'execution', 'errorCode'], optional: PROOF, effects: AUTHORISED },
};

/** The fields that are present: a property that is `undefined` is absent, as it is once stored. */
function present(value: Fields): string[] {
  return Object.keys(value).filter((key) => value[key] !== undefined);
}

/** Refuses a missing field and a field that is not named. Returns the object. */
function exact(value: unknown, label: string, required: readonly string[], optional: readonly string[] = []): Fields {
  if (!isPlainRecord(value)) throw invalid(`${label} must be an object`);
  const keys = present(value);
  const missing = required.find((key) => !keys.includes(key));
  if (missing !== undefined) throw invalid(`${label} lacks ${missing}`);
  const unknown = keys.find((key) => !required.includes(key) && !optional.includes(key));
  if (unknown !== undefined) throw invalid(`${label} has a field that a receipt does not have: ${unknown.slice(0, 64)}`);
  return value;
}

/**
 * A text is any string the kernel contract allows: empty, long, or not well-formed. Some of them
 * come from outside (the action id as it was asked for), and a receipt of something that happened
 * is never refused for the form of a text. How long it may be stored is `boundTexts`' concern.
 */
const text: Check = (value, label) => {
  if (typeof value !== 'string') throw invalid(`${label} must be a text`);
};
const actorKind: Check = (value, label) => {
  if (!ACTOR_KINDS.includes(value as ActorKind)) throw invalid(`${label} must be a kind of actor`);
};
const time: Check = (value, label) => void checkTime(value, label);

const digest: Check = (value, label) => {
  const fields = exact(value, label, ['alg', 'value']);
  text(fields['alg'], `${label} algorithm`);
  text(fields['value'], `${label} value`);
};

const actor: Check = (value, label) => {
  const fields = exact(value, label, ['kind', 'id'], ['onBehalfOf']);
  actorKind(fields['kind'], `${label} kind`);
  text(fields['id'], `${label} id`);
  if (fields['onBehalfOf'] !== undefined) actor(exact(fields['onBehalfOf'], `${label} principal`, ['kind', 'id']), `${label} principal`);
};

/** An object whose fields are each checked by the check named for them; `optional` lists those that may be absent. */
function part(checks: Readonly<Record<string, Check>>, optional: readonly string[] = []): Check {
  const required = Object.keys(checks).filter((key) => !optional.includes(key));
  return (value, label) => {
    const fields = exact(value, label, required, optional);
    for (const key of present(fields)) (checks[key] as Check)(fields[key], `${label} ${key}`);
  };
}

const reasons: Check = (value, label) => {
  if (!Array.isArray(value) || value.length === 0) throw invalid(`${label} must name at least one reason`);
  for (const reason of value) part({ code: text, ruleId: text, message: text }, ['ruleId', 'message'])(reason, label);
};

const CHECKS: Readonly<Record<string, Check>> = {
  id: text,
  sessionId: text,
  turnId: text,
  idempotencyKey: text,
  continues: text,
  actor,
  timings: part({
    requestedAt: time,
    recordedAt: time,
    durationMs: (value, label) => {
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) throw invalid(`${label} must be a number, 0 or more`);
    },
  }),
  requestedActionId: text,
  argumentHash: digest,
  tokenHash: digest,
  resultHash: digest,
  errorCode: (value, label) => {
    if (!(Object.values(ErrorCodes) as unknown[]).includes(value)) throw invalid(`${label} must be an error code of the platform`);
  },
  action: part({ id: text, version: text, access: text, riskTier: text }),
  policy: part({ version: text, effect: text, reasons, decidedAt: time }),
  confirmation: part({ method: text, tokenHash: digest, confirmedBy: actor, confirmedAt: time }),
  mandate: part({ id: text, hash: digest }),
  execution: part({ kind: text, target: text, bindingSource: text, bindingVersion: text, region: text, startedAt: time, finishedAt: time }, ['region']),
};

/** A decision and the proof it needs: a confirmation for `confirm`, and none for `allow`. */
function checkDecision(body: Fields, shape: Shape): void {
  if (!shape.effects) return;
  const effect = (body['policy'] as Fields)['effect'];
  if (!shape.effects.includes(effect as string)) throw invalid('the receipt carries a decision that its stage and outcome cannot have');
  if (shape.effects !== AUTHORISED) return;
  const confirmed = body['confirmation'] !== undefined;
  if (effect === 'confirm' ? !confirmed || body['mandate'] !== undefined : confirmed) {
    throw invalid('a confirm decision is followed by its confirmation and nothing else, an allow decision by no confirmation');
  }
}

/**
 * What can be checked of a receipt body without the action catalogue: that it is this tenant's, is
 * not already signed, and has exactly the fields its stage and outcome have in the kernel contract.
 * Returns the receipt's id.
 */
export function checkReceiptBody(body: ReceiptBody, tenantId: string): string {
  if (!isPlainRecord(body)) throw invalid('a receipt body must be an object');
  const fields = body as unknown as Fields;
  if (fields['tenantId'] !== tenantId) throw new PlatformError(ErrorCodes.TENANT_SCOPE_VIOLATION, 'a receipt can only be written to the ledger of the tenant it names');
  if (fields['schemaVersion'] !== 1) throw invalid('unknown receipt schema version');
  if (fields['signature'] !== undefined) throw invalid('a receipt body is unsigned; the ledger signs it');
  const shape = SHAPES[`${String(fields['stage'])}/${String(fields['outcome'])}`];
  if (!shape) throw invalid('unknown receipt stage or outcome');
  exact(fields, 'a receipt', [...BASE, ...shape.required], [...BASE_OPTIONAL, ...(shape.optional ?? [])]);
  for (const key of present(fields)) CHECKS[key]?.(fields[key], `the receipt's ${key}`);
  checkDecision(fields, shape);
  // The id is the key the receipt is stored and found under, and the writer's own choice. It is never replaced, so it must not look replaced.
  const id = checkText(fields['id'], 'receipt id');
  if (id.startsWith(TEXT_DIGEST_PREFIX)) throw invalid(`a receipt id does not start with ${TEXT_DIGEST_PREFIX}`);
  return id;
}

/** The longest text a receipt stores as it is, in UTF-16 units. */
export const MAX_RECEIPT_TEXT = 1024;
/** How a text starts that stands for another: `<prefix><hash algorithm>:<digest>:<length of the text in UTF-16 units>`. */
export const TEXT_DIGEST_PREFIX = 'ameen.text-digest-v1:';

/**
 * The body with every text within the bound. A text longer than `MAX_RECEIPT_TEXT` is replaced by
 * the digest of its JSON form and its length, so a receipt stays small whatever was asked; a text
 * that itself starts like such a replacement is replaced too, so that a replacement is never
 * mistaken for what a caller sent. Whoever holds the text can compute the digest and compare.
 */
export function boundTexts<T extends JsonValue>(crypto: CryptoRegistry, value: T): T {
  if (typeof value === 'string') {
    if (value.length <= MAX_RECEIPT_TEXT && !value.startsWith(TEXT_DIGEST_PREFIX)) return value;
    const { alg, value: digest } = crypto.hash('sha-256', JSON.stringify(value));
    return `${TEXT_DIGEST_PREFIX}${alg}:${digest}:${value.length}` as T;
  }
  if (Array.isArray(value)) return value.map((item) => boundTexts(crypto, item as JsonValue)) as unknown as T;
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value as JsonObject).map(([key, item]) => [key, boundTexts(crypto, item)])) as T;
}
