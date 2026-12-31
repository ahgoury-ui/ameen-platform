/**
 * What is remembered of a decision, so that another set of rules can be tried on it: what a rule can
 * read, and nothing else. People and sessions are named by digests, a text is never kept, and what
 * was there and is not kept is named, so that nobody takes it for absent. Decision 0121.
 */
import { AUTH_LEVELS, sessionName, tenantIdOf, type ActionDef, type ActorKind, type ActorRef, type AuthLevel, type AutonomyLevel, type CryptoRegistry, type JsonObject, type JsonPrimitive, type PolicyRequest, type RiskTier, type SlotDef, type TenantScope } from '@ameen/kernel';

/** How a person or an address is named in what is kept. */
export type NameOf = (scope: TenantScope, value: string) => Promise<string>;

export interface NamedActor {
  readonly kind: ActorKind;
  readonly id: string;
  readonly onBehalfOf?: { readonly kind: ActorKind; readonly id: string };
}

export interface KeptFacts {
  readonly v: 1;
  readonly at: string;
  readonly customer: { readonly id?: string; readonly authLevel: AuthLevel };
  readonly channel: { readonly kind: string; readonly address?: string };
  readonly actor: NamedActor;
  readonly session: string;
  readonly level: AutonomyLevel;
  readonly action: {
    readonly id: string;
    readonly version: string;
    readonly access: ActionDef['access'];
    readonly riskTier: RiskTier;
    readonly dataClassification: string;
    readonly idempotent: boolean;
    readonly confirmation: ActionDef['confirmation'];
    /** The argument that carries the quantity, when the action has one. */
    readonly amount?: string;
  };
  readonly args: Readonly<Record<string, JsonPrimitive>>;
  /** Arguments that were there and are not kept, by name. */
  readonly left: readonly string[];
  /** Members of the context that were there. Their values are never kept. */
  readonly context: readonly string[];
}

const KEPT_TYPES: readonly SlotDef['type'][] = ['amount', 'number', 'integer', 'boolean', 'date', 'datetime', 'enum'];
const OPEN: readonly string[] = ['public', 'internal'];
const CLOSED: readonly string[] = ['personal', 'sensitive', 'secret'];

/**
 * The quantity of the action is kept under a class of a pack's own too, because the limits count it
 * already. Another amount, such as an income or a debt, no limit counts: it is kept like any other
 * argument, under an open class only. A text never is, whatever its class says.
 */
function mayKeep(slot: SlotDef | undefined, value: unknown, quantity: string | undefined): value is JsonPrimitive {
  if (slot === undefined || slot.bind !== undefined || (typeof value === 'object' && value !== null)) return false;
  const { name, type, classification } = slot;
  if (type === 'amount' && name === quantity) return classification === undefined || !CLOSED.includes(classification);
  return KEPT_TYPES.includes(type) && (classification === undefined || OPEN.includes(classification));
}

async function namedActor(nameOf: (value: string) => Promise<string>, { kind, id, onBehalfOf }: ActorRef): Promise<NamedActor> {
  return { kind, id: await nameOf(id), ...(onBehalfOf === undefined ? {} : { onBehalfOf: { kind: onBehalfOf.kind, id: await nameOf(onBehalfOf.id) } }) };
}

export async function factsToKeep(scope: TenantScope, request: PolicyRequest, name: NameOf, crypto: Pick<CryptoRegistry, 'hash'>): Promise<KeptFacts> {
  const { action, args, actor, customer, channel, context = {} } = request;
  const nameOf = (value: string): Promise<string> => name(scope, value);
  const slots = new Map(action.slots.map((slot) => [slot.name, slot]));
  const amount = action.slots.find(({ type }) => type === 'amount')?.name;
  const keeps = (key: string, value: unknown): value is JsonPrimitive => mayKeep(slots.get(key), value, amount);
  const given = Object.entries(args).filter(([, value]) => value !== undefined && value !== null);
  return {
    v: 1, at: request.at, level: request.strategyLevel, session: sessionName(crypto, tenantIdOf(scope), request.sessionId),
    customer: { authLevel: customer.authLevel, ...(customer.id === undefined ? {} : { id: await nameOf(customer.id) }) },
    channel: { kind: channel.kind, ...(typeof channel.address === 'string' ? { address: await nameOf(channel.address) } : {}) },
    actor: await namedActor(nameOf, actor),
    action: { id: action.id, version: action.version, access: action.access, riskTier: action.riskTier, dataClassification: action.dataClassification, idempotent: action.idempotent, confirmation: action.confirmation, ...(amount === undefined ? {} : { amount }) },
    args: Object.fromEntries(given.filter(([key, value]) => keeps(key, value))) as Record<string, JsonPrimitive>,
    left: given.filter(([key, value]) => !keeps(key, value)).map(([key]) => key).sort(),
    context: Object.keys(context).sort(),
  };
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const areTexts = (value: unknown): boolean => Array.isArray(value) && value.every((one) => typeof one === 'string');

/** What was kept, when it is what this version writes. Anything else is as good as not there, and is counted so. */
export function keptFacts(value: unknown): KeptFacts | undefined {
  if (!isRecord(value) || value['v'] !== 1 || typeof value['at'] !== 'string' || !Number.isFinite(Date.parse(value['at'])) || typeof value['session'] !== 'string') return undefined;
  const { customer, channel, actor, action, args, left, context } = value;
  if (![customer, channel, actor, action, args].every(isRecord) || !areTexts(left) || !areTexts(context)) return undefined;
  if (!(AUTH_LEVELS as readonly unknown[]).includes((customer as JsonObject)['authLevel']) || typeof (action as JsonObject)['id'] !== 'string') return undefined;
  return value as unknown as KeptFacts;
}
