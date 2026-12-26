/**
 * Where a draft is tried: a throwaway copy of the platform with nothing in it but the draft, given
 * to the control plane by the server. It has no way out: every system answers with made-up values,
 * so no real system, no customer, no counter and no ledger of the tenant is touched. Decision 0070.
 */
import type { Trial } from '@ameen/action-gateway';
import type { ActionBinding, ActionDef, ConnectorDef, JsonObject, JsonValue, Tenant, UiPayload } from '@ameen/kernel';
import type { Overlay } from '@ameen/packs';
import type { ImportedField, ImportedOperation } from '@ameen/action-gateway';
import type { Choice } from './draft.js';

export interface SandboxInput {
  readonly tenant: Tenant;
  readonly overlay: Overlay;
  readonly rules: JsonObject | null;
  readonly connectors: readonly ConnectorDef[];
  readonly bindings: readonly ActionBinding[];
  /** What each operation answers, by the connection's id and the operation's name. */
  readonly samples: Readonly<Record<string, JsonValue>>;
}

/** What the person who tries it writes, or whether they press yes or no on the question that stands. */
export type SandboxTurn = { readonly text: string } | { readonly confirm: boolean };

export interface SandboxReply {
  readonly text: string;
  readonly ui: readonly UiPayload[];
  readonly asksToConfirm: boolean;
  /** What would have been sent to the system in this turn, for the person who looks on. */
  readonly ran: readonly { readonly system: string; readonly sent: JsonObject }[];
}

export interface SandboxPort {
  /** The whole conversation from its start, each time in a new sandbox. Nothing of it is kept. */
  chat(input: SandboxInput, talk: { readonly turns: readonly SandboxTurn[]; readonly locale: string; readonly signedIn: boolean }): Promise<readonly SandboxReply[]>;
  /** One read with a made-up answer, through the same mapping and masks as a real one. */
  preview(input: SandboxInput, read: { readonly action: ActionDef; readonly args: JsonObject }): Promise<Trial>;
}

/** Who the customer in the sandbox is. Nobody. */
export const SANDBOX_CUSTOMER = 'sandbox-customer';

function valueOf({ name, type, values, minimum }: Pick<ImportedField, 'name' | 'type' | 'values' | 'minimum'>, item: number): JsonValue {
  switch (type) {
    case 'integer': return Math.ceil(minimum ?? 0) + item;
    case 'number': case 'amount': return (minimum ?? 0) + item + 0.5;
    case 'boolean': return true;
    case 'date': return `2030-01-0${item}`;
    case 'datetime': return `2030-01-0${item}T09:00:00Z`;
    case 'enum': return values?.[0] ?? 'sample';
    default: return `Sample ${name.replace(/[_-]+/g, ' ')} 000${item}`;
  }
}

/** Writes a made-up value at a pointer, twice where the pointer goes through a list. */
function put(target: JsonObject, tokens: readonly string[], value: (item: number) => JsonValue, item: number): JsonValue {
  const [token, ...rest] = tokens;
  if (token === undefined) return value(item);
  if (token === '*') return [1, 2].map((index) => put((Array.isArray(target) ? (target[index - 1] ?? {}) : {}) as JsonObject, rest, value, index));
  const name = token.replace(/~1/g, '/').replace(/~0/g, '~');
  const below = typeof target === 'object' && target !== null && !Array.isArray(target) && Object.hasOwn(target, name) ? target[name] : undefined;
  return { ...target, [name]: put((below ?? {}) as JsonObject, rest, value, item) };
}

/** A made-up answer of an operation: a value for every field it describes, and for those a person added. */
export function sampleOf(operation: ImportedOperation, choice: Choice): JsonValue {
  const described = new Set(operation.outputs.map(({ pointer }) => pointer));
  const added = Object.keys(choice.results).filter((pointer) => !described.has(pointer)).map((pointer) => ({ pointer, name: pointer.split('/').filter((token) => token !== '*').at(-1) ?? 'value', type: 'string' as const }));
  let answer: JsonValue = {};
  for (const field of [...operation.outputs, ...added]) answer = put(answer as JsonObject, field.pointer.split('/').slice(1), (item) => valueOf(field, item), 1);
  return answer;
}
