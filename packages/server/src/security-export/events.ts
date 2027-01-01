/**
 * What leaves for a customer's SIEM: entries of the tenant's ledger that are about security, in
 * the form of OCSF 1.10.0 (docs/decisions/0112). The list is closed. An entry of another type does
 * not leave, and of one that does, only what the list names: a fixed sentence, codes, and ids that
 * the platform or the tenant's configuration gave. People are named by a code that is the same for
 * the same person of this tenant and leads to nobody outside it. Reasons that somebody typed,
 * notes and values stay in the ledger, where the number of the event finds them.
 */
import type { JsonObject } from '@ameen/kernel';
import { detectPersonalData } from '@ameen/model-gateway';
import type { LedgerRecord } from '@ameen/trust';

export const OCSF_VERSION = '1.10.0';

const CLASSES = { authentication: { class: 3002, category: 3 }, entity: { class: 3004, category: 3 }, finding: { class: 2004, category: 2 } } as const;
/** `severity_id` of OCSF. */
const [INFORMATIONAL, LOW, MEDIUM, HIGH] = [1, 2, 3, 4] as const;
/** `activity_id` of the class Entity Management. */
const [CREATE, READ, UPDATE, DELETE, DISABLE, ACTIVATE, DEACTIVATE] = [1, 2, 3, 4, 9, 10, 11] as const;

interface Kind {
  readonly as: keyof typeof CLASSES;
  /** What happened, in one sentence that is always the same. */
  readonly says: string;
  readonly severity: number;
  readonly activity?: number;
  readonly failed?: true;
  /** What kind of thing it was done to, when the entry's subject may be named. Of a `person` only the code. */
  readonly about?: string;
  readonly person?: true;
  /** A member of the entry's data that holds a code: why it was refused, or which kind of thing. */
  readonly code?: string;
  /** Something was kept from happening. */
  readonly blocked?: true;
}

const entity = (says: string, activity: number, severity: number, about: string, more: Partial<Kind> = {}): Kind => ({ as: 'entity', says, activity, severity, about, ...more });
const finding = (says: string, severity: number, more: Partial<Kind> = {}): Kind => ({ as: 'finding', says, severity, ...more });

export const SECURITY_EVENTS: Readonly<Record<string, Kind>> = Object.freeze({
  // Sign-ins.
  'server.staff.signed_in': { as: 'authentication', says: 'A member of staff signed in to the console', activity: 1, severity: INFORMATIONAL },
  'server.staff.signed_out': { as: 'authentication', says: 'A member of staff signed out of the console', activity: 2, severity: INFORMATIONAL },
  'server.staff.sign_in_failed': { as: 'authentication', says: 'A sign-in to the console failed', activity: 1, severity: LOW, failed: true, code: 'reason' },
  'identity.authentication.refused': { as: 'authentication', says: 'A credential was refused', activity: 1, severity: LOW, failed: true, code: 'reason' },
  // Requests that were not let through, and attacks in what a customer or a document says.
  'identity.tenant.refused': finding('A request that named this tenant without a right to was refused', MEDIUM, { code: 'reason', blocked: true }),
  'server.request.refused': finding('A request was refused at the way in', LOW, { code: 'reason', blocked: true }),
  'server.limit.reached': finding('A limit on requests or on failed sign-ins was reached', LOW, { code: 'limit', blocked: true }),
  'identity.records.dropped': finding('There were more refusals than could be recorded one by one', MEDIUM),
  'runtime.guard.input': finding('An attack in a message was blocked', MEDIUM, { code: 'category', blocked: true }),
  'runtime.guard.result': finding('Instructions hidden in a document or in the answer of a system were left out', MEDIUM, { code: 'category', blocked: true }),
  'runtime.confirmation.refused': finding('Somebody other than the customer answered a confirmation', MEDIUM, { code: 'reason', blocked: true }),
  'metering.limit.near': finding('What the plan of the tenant includes is nearly used up', LOW, { code: 'measure' }),
  'metering.limit.reached': finding('What the plan of the tenant includes is used up', MEDIUM, { code: 'measure' }),
  'whatsapp.request.refused': finding('A notice at the address of the WhatsApp channel was refused', MEDIUM, { code: 'reason', blocked: true }),
  'whatsapp.sign_in.refused': { as: 'authentication', says: 'A sign-in of a customer for a WhatsApp conversation was refused', activity: 1, severity: LOW, failed: true, code: 'reason' },
  'call.request.refused': finding('A request at the address of the telephone line was refused', MEDIUM, { code: 'reason', blocked: true }),
  'call.sign_in.refused': { as: 'authentication', says: 'Too many wrong digits were keyed in in calls, and none are taken for a while', activity: 1, severity: MEDIUM, failed: true, code: 'reason' },
  // What somebody tried without the permission for it.
  'identity.access.denied': entity('Something was asked for without the permission for it', READ, LOW, 'permission', { failed: true, code: 'reason', blocked: true }),
  'identity.agent.refused': entity('An agent without a right to was refused', READ, LOW, 'agent', { failed: true, code: 'reason', blocked: true }),
  'identity.exchange.refused': entity('A token for another system was refused', READ, LOW, 'token exchange', { failed: true, code: 'reason', blocked: true }),
  'approval.refused': entity('A step of an approval was refused', UPDATE, MEDIUM, 'change', { failed: true, code: 'reason', blocked: true }),
  'break_glass.refused': entity('An emergency use was refused', ACTIVATE, MEDIUM, 'emergency grant', { failed: true, code: 'reason', blocked: true }),
  // Keys and access.
  'identity.api_key.issued': entity('An API key was issued', CREATE, MEDIUM, 'API key'),
  'identity.api_key.expiry_set': entity('The end of an API key was set', UPDATE, LOW, 'API key'),
  'identity.api_key.revoked': entity('An API key was revoked', DISABLE, LOW, 'API key'),
  'identity.agent.registered': entity('An agent was registered or changed', UPDATE, MEDIUM, 'agent'),
  'identity.roles.assigned': entity('The roles of somebody were set', UPDATE, MEDIUM, 'role assignment', { person: true }),
  'identity.access.configured': entity('Who may write without signing in was set', UPDATE, MEDIUM, 'access settings'),
  'identity.issuer.configured': entity('An issuer of sign-ins was set', UPDATE, HIGH, 'issuer'),
  'identity.issuer.removed': entity('An issuer of sign-ins was removed', DELETE, MEDIUM, 'issuer'),
  'identity.host.bound': entity('A host name was bound to the tenant', CREATE, MEDIUM, 'host name'),
  'identity.host.unbound': entity('A host name was taken from the tenant', DELETE, MEDIUM, 'host name'),
  'identity.exchange.configured': entity('An exchange of tokens was set', UPDATE, MEDIUM, 'token exchange'),
  'identity.exchange.removed': entity('An exchange of tokens was removed', DELETE, LOW, 'token exchange'),
  'server.web.configured': entity('The settings of the web channel were set', UPDATE, LOW, 'web channel'),
  'voice.channel.configured': entity('Speaking in the chat was turned on or off', UPDATE, HIGH, 'messaging channel'),
  'call.channel.configured': entity('The telephone was turned on or off', UPDATE, HIGH, 'messaging channel'),
  'whatsapp.channel.configured': entity('The WhatsApp channel was turned on or off', UPDATE, HIGH, 'messaging channel'),
  'action.connector.activated': entity('A connection to a system was put in force', ACTIVATE, MEDIUM, 'connector'),
  'action.connector.removed': entity('A connection to a system was removed', DELETE, LOW, 'connector'),
  'action.connector.revoked': entity('A connection to a system was revoked', DISABLE, MEDIUM, 'connector'),
  'policy.rule_set.activated': entity('A rule set was put in force', ACTIVATE, MEDIUM, 'rule set'),
  'policy.rule_set.bootstrapped': entity('The first rule set was put in force by one person', ACTIVATE, HIGH, 'rule set'),
  'policy.effect.made': entity('The effect of proposed rules on past requests was looked at', READ, INFORMATIONAL, 'rule set'),
  'policy.effect.no_history': entity('The approval of rules was asked for, and there were no past requests to try them on', UPDATE, INFORMATIONAL, 'rule set'),
  // Use of privileges.
  'approval.submitted': entity('A change was asked for', CREATE, INFORMATIONAL, 'change', { code: 'kind' }),
  'approval.approved': entity('A change was approved', UPDATE, INFORMATIONAL, 'change', { code: 'kind' }),
  'approval.rejected': entity('A change was rejected', UPDATE, INFORMATIONAL, 'change', { code: 'kind' }),
  'approval.applied': entity('An approved change took effect', UPDATE, LOW, 'change', { code: 'kind' }),
  'approval.apply_failed': entity('An approved change could not be carried out', UPDATE, LOW, 'change', { failed: true, code: 'kind' }),
  'runtime.mode.changed': entity('The switch of the assistant was set', UPDATE, MEDIUM, 'switch', { code: 'mode' }),
  'admin.personal_data.read': entity('Staff looked at data about people', READ, INFORMATIONAL, 'personal data', { code: 'what' }),
  'config.bundle.exported': entity('The configuration was exported', READ, LOW, 'configuration'),
  'config.bundle.applied': entity('A configuration was put in force from a file', UPDATE, MEDIUM, 'configuration'),
  'evidence.pack.started': entity('A signed pack of evidence was begun', READ, LOW, 'pack of evidence'),
  'evidence.pack.created': entity('A signed pack of evidence was given out', READ, LOW, 'pack of evidence'),
  'evidence.pack.broken_off': entity('A pack of evidence was broken off after a part of it may have left', READ, LOW, 'pack of evidence', { failed: true, code: 'reason' }),
  'tenant.archive.started': entity('An archive of everything of the tenant was begun', READ, HIGH, 'archive of the tenant'),
  'tenant.archive.created': entity('An archive of everything of the tenant was given out', READ, HIGH, 'archive of the tenant'),
  'tenant.archive.broken_off': entity('An archive was broken off after a part of it may have left', READ, HIGH, 'archive of the tenant', { failed: true, code: 'reason' }),
  'retention.schedule.changed': entity('How long data is kept was set', UPDATE, LOW, 'retention schedule'),
  // Emergencies.
  'break_glass.opened': entity('An emergency grant was opened', CREATE, HIGH, 'emergency grant', { code: 'kind' }),
  'break_glass.used': entity('An emergency grant was used in place of a second person', ACTIVATE, HIGH, 'emergency grant', { code: 'kind' }),
  'break_glass.closed': entity('An emergency grant was closed', DEACTIVATE, INFORMATIONAL, 'emergency grant'),
  'break_glass.reviewed': entity('The use of an emergency grant was reviewed', UPDATE, LOW, 'emergency grant'),
  // This export itself.
  'security.export.configured': entity('The export of security events was set', UPDATE, HIGH, 'security export', { code: 'to' }),
  'security.export.gap': finding('Entries of the ledger were removed before they could be exported', HIGH, { code: 'reason' }),
  // Not an entry: the kind of the record itself.
  recovery: finding('A damaged ledger was continued after two people decided it', HIGH),
});

/** The code of a person: the same for the same one, and nothing anybody could look for. */
export type NameOf = (kind: string, id: string) => string;

const PLAIN = /^[A-Za-z0-9][A-Za-z0-9 ._:@/*-]{0,199}$/;
/** An id or a code that says nothing about a person, or nothing. */
const plain = (value: unknown): string | undefined => (typeof value === 'string' && PLAIN.test(value) && !value.includes('@') && detectPersonalData(value).length === 0 ? value : undefined);

const PEOPLE = new Set(['staff', 'customer', 'external_agent', 'agent']);
const USER_TYPES: Readonly<Record<string, readonly [number, string]>> = { staff: [1, 'User'], customer: [1, 'User'], service: [4, 'Service'], system: [3, 'System'] };

function userOf(actor: unknown, nameOf: NameOf): JsonObject {
  const { kind, id } = (actor ?? {}) as { readonly kind?: unknown; readonly id?: unknown };
  if (typeof kind !== 'string' || typeof id !== 'string' || id === '') return { uid: 'unknown', type_id: 0, type: 'Unknown' };
  const [type_id, type] = USER_TYPES[kind] ?? [99, 'Other'];
  return { uid: PEOPLE.has(kind) ? nameOf(kind, id) : (plain(id) ?? nameOf(kind, id)), type_id, type };
}

/** What the entry is about, by its subject `kind:id`. */
function entityOf({ about = 'object', person }: Kind, subject: unknown, nameOf: NameOf): JsonObject {
  const text = typeof subject === 'string' && subject !== '' ? subject : 'unknown';
  return { type_id: 99, type: about, uid: person ? nameOf('subject', text) : (plain(text) ?? nameOf('subject', text)) };
}

/** The kind of an entry, and whether it says that the thing could not be done after all. */
function kindOf(record: LedgerRecord): { readonly type: string; readonly kind: Kind } | undefined {
  const type = record.kind === 'entry' ? record.body['type'] : record.kind;
  if (typeof type !== 'string') return undefined;
  if (Object.hasOwn(SECURITY_EVENTS, type)) return { type, kind: SECURITY_EVENTS[type] as Kind };
  const done = type.replace(/_failed$/, '');
  const kind = done !== type && Object.hasOwn(SECURITY_EVENTS, done) ? (SECURITY_EVENTS[done] as Kind) : undefined;
  return kind && { type, kind: { ...kind, says: `This was recorded and could not be done: ${kind.says}`, failed: true } };
}

/** One entry of the ledger as an event, or nothing when it is not about security. */
export function eventOf(tenantId: string, record: LedgerRecord, nameOf: NameOf): JsonObject | undefined {
  const found = kindOf(record);
  if (!found) return undefined;
  const { type, kind } = found;
  const { actor, subject, occurredAt } = record.body;
  const data = (record.body['data'] ?? {}) as JsonObject;
  // A card number or a password that was taken out of a message is no attack.
  if (type === 'runtime.guard.input' && data['removed'] !== undefined) return undefined;
  const shape = CLASSES[kind.as];
  const activity = kind.activity ?? CREATE;
  // With a part of the record's hash: after a lost end of the ledger the numbers are used again, for other records.
  const uid = `${tenantId}:${record.sequence}:${record.hash.value.slice(0, 16)}`;
  const recorded = Date.parse(record.recordedAt);
  const happened = typeof occurredAt === 'string' ? Date.parse(occurredAt) : Number.NaN;
  const code = kind.code === undefined ? undefined : plain(data[kind.code]);
  const about = record.kind === 'entry' ? subject : 'ledger';
  return {
    category_uid: shape.category, class_uid: shape.class, activity_id: activity, type_uid: shape.class * 100 + activity, severity_id: kind.severity,
    time: Number.isNaN(happened) ? recorded : happened, message: kind.says,
    metadata: { version: OCSF_VERSION, uid, sequence: record.sequence, event_code: type, log_name: 'audit', logged_time: recorded, tenant_uid: tenantId, product: { name: 'Ameen Platform', uid: 'ameen-platform' }, ...(kind.blocked && kind.as !== 'authentication' ? { profiles: ['security_control'] } : {}) },
    ...(code === undefined ? {} : { status_code: code }),
    ...(kind.blocked ? { action_id: 2, disposition_id: 2 } : {}),
    ...(kind.as === 'finding' ? { status_id: 1, finding_info: { uid, title: kind.says, types: [code ?? type] } } : { status_id: kind.failed ? 2 : 1 }),
    ...(kind.as === 'entity' ? { entity: entityOf(kind, about, nameOf), actor: { user: userOf(actor, nameOf) } } : {}),
    // Of a sign-in that failed, nobody knows who it was.
    ...(kind.as === 'authentication' ? { user: userOf(kind.failed ? undefined : actor, nameOf), service: { name: type.startsWith('server.staff.') ? 'console' : 'platform' } } : {}),
  };
}
