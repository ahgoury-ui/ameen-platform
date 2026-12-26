/**
 * The connection of a draft against the one that is in force under the same name. Everything that
 * is in force on it stays as it is: a draft adds operations and may give it another display name,
 * and whatever else it would change is refused. So a setting that is added to connections one day
 * is carried along without anybody having to think of it here. Decision 0069.
 */
import type { ImportedOperation } from '@ameen/action-gateway';
import { canonicalJson, type ActionBinding, type ConnectorDef, type JsonObject, type JsonValue } from '@ameen/kernel';
import { plain, type Choice, type Connection } from './draft.js';

export type Chosen = readonly (readonly [ImportedOperation, Choice])[];
type Tell = (code: string, operation?: string) => void;

const PLACE = { rest: 'operations', mcp: 'tools' } as const;

/** What the connection may do for this operation. */
function permitted({ rest, tool, idempotency }: ImportedOperation, { access }: Choice): JsonObject {
  if (rest) return { method: rest.method, path: rest.path, access, ...(rest.headers.length > 0 ? { headers: [...rest.headers] } : {}), ...(idempotency === undefined || access === 'read' ? {} : { idempotencyHeader: idempotency.toLowerCase() }) };
  return { access, digest: tool?.digest ?? '', ...(idempotency === undefined || access === 'read' ? {} : { idempotencyArgument: idempotency }) };
}

/** The operations a connection has, by name. */
export function operationsOf(connector: JsonObject | undefined, kind: Connection['kind']): ReadonlyMap<string, JsonValue> {
  const found = (connector?.['settings'] as JsonObject | undefined)?.[PLACE[kind]];
  return new Map(typeof found === 'object' && found !== null && !Array.isArray(found) ? Object.entries(found as JsonObject) : []);
}

/** The connection with the operations given to it, over the one that is in force. */
export function connectorOf(where: Connection, chosen: Chosen, now: JsonObject | undefined): ConnectorDef {
  const { auth, credentialRef, id, kind, displayName, region, location } = where;
  const base = now ?? { id, kind, region, location, ...(credentialRef === undefined ? {} : { credentialRef }), readOnly: false, enabled: true, settings: auth ? { auth } : {} };
  const operations = Object.fromEntries([...operationsOf(now, kind), ...chosen.map(([operation, choice]) => [operation.name, permitted(operation, choice)] as const)]);
  return plain({ ...base, displayName, settings: { ...(base.settings as JsonObject), [PLACE[kind]]: operations } }) as unknown as ConnectorDef;
}

/** What makes it another system, or another way to it. */
const partsOf = (value: JsonObject, auth: JsonValue | undefined): string => canonicalJson(plain([value['kind'], value['location'], value['region'], value['credentialRef'] ?? null, auth ?? null]));

/** Two entries for the same operation that let it do the same. A tool that its server defines anew is the same tool under another digest, and is named to whoever decides. */
function doesTheSame(now: JsonValue | undefined, next: JsonObject): boolean {
  if (typeof now !== 'object' || now === null || Array.isArray(now)) return false;
  const { digest: _was, ...before } = now as JsonObject;
  const { digest: _is, ...after } = next;
  return canonicalJson(before) === canonicalJson(after);
}

/** What stands against using the connection of a draft for these operations. `actionOf`: the action a draft makes of an operation, if it makes one. */
export function checkPlace(where: Connection, chosen: Chosen, now: JsonObject | undefined, bindings: readonly ActionBinding[], actionOf: (operation: string) => string | undefined, tell: Tell): void {
  if (!now) return;
  // Another address under a name in use would lead what runs today to another system.
  if (partsOf(now, (now['settings'] as JsonObject | undefined)?.['auth']) !== partsOf(plain(where) as JsonObject, plain(where.auth ?? null))) tell('connection_differs');
  // Somebody switched it off or made it read-only. A draft does not undo that on the way.
  if (now['enabled'] !== true) tell('connection_disabled');
  const operations = operationsOf(now, where.kind);
  for (const [operation, choice] of chosen) {
    if (now['readOnly'] !== false && choice.access === 'write') tell('connection_read_only', operation.name);
    const used = bindings.some(({ actionId, target }) => target.ref === where.id && target.operation === operation.name && actionId !== actionOf(operation.name));
    if (used && !doesTheSame(operations.get(operation.name), permitted(operation, choice))) tell('operation_taken', operation.name);
  }
}

export interface PlaceChange {
  readonly what: 'name' | 'operation_added' | 'operation_changed';
  readonly name?: string;
  readonly from?: JsonValue;
  readonly to?: JsonValue;
}

/** What would be different on a connection that is in force already. */
export function placeChanges(now: JsonObject | undefined, next: ConnectorDef, kind: Connection['kind']): readonly PlaceChange[] {
  if (!now) return [];
  const before = operationsOf(now, kind);
  return [
    ...(now['displayName'] === next.displayName ? [] : [{ what: 'name', from: now['displayName'] ?? null, to: next.displayName } as const]),
    ...[...operationsOf(plain(next) as JsonObject, kind)].flatMap(([name, to]): PlaceChange[] => {
      const from = before.get(name);
      if (from === undefined) return [{ what: 'operation_added', name }];
      return canonicalJson(from) === canonicalJson(to) ? [] : [{ what: 'operation_changed', name, from, to }];
    }),
  ];
}
