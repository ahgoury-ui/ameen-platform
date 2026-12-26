/** One part of a tenant's configuration: how it is read, who may change it, and how it is made to be as wanted. */
import { canonicalJson, type ActorRef, type JsonObject, type JsonValue, type Principal, type TenantScope } from '@ameen/kernel';
import type { Permission } from '@ameen/identity';
import type { ChangeKind } from '@ameen/policy';
import type { ControlPlaneDeps } from '../deps.js';

export interface Acting {
  readonly scope: TenantScope;
  /** Whose permissions the modules ask for. */
  readonly by: Principal;
  readonly actor: ActorRef;
  /** The approved change this is part of. */
  readonly changeId: string;
  /** Two of the operator's people decided, so a host name needs no proof in the DNS. */
  readonly platform: boolean;
  /** Told what stays as it is although the bundle has it otherwise: one item of a part that has a `key`, or the whole part. */
  readonly keeps: (note: string, item?: string) => void;
}

export interface Part {
  readonly name: string;
  /** What the person who asks and the person who approves must hold for this part to change: the same as for changing it alone. */
  readonly maker: Permission;
  readonly checker: Permission;
  /** What a person must hold to read this part by itself, and so in a bundle. Whoever may approve the part holds it. */
  readonly reader: Permission;
  /** What tells the items of a part apart, where some of them may stay as they are. */
  readonly key?: (item: JsonObject) => string;
  collect(scope: TenantScope): Promise<JsonValue>;
  /** What is there and what is wanted as a person compares them, where a list by its places would show one line more as a change of all that follow. */
  shown?(current: JsonValue, wanted: JsonValue): { readonly current: JsonValue; readonly wanted: JsonValue };
  /** Further conditions on whoever asks or approves, for exactly this content. */
  permits?(scope: TenantScope, who: Principal, wanted: JsonValue, current: JsonValue, as: 'maker' | 'checker'): Promise<void>;
  /** Makes it so. Safe to repeat: what is already as wanted is not touched. */
  apply(acting: Acting, wanted: JsonValue, current: JsonValue): Promise<void>;
}

export type PartOf = (deps: ControlPlaneDeps) => Part;

export const same = (left: unknown, right: unknown): boolean => canonicalJson((left ?? null) as JsonValue) === canonicalJson((right ?? null) as JsonValue);
export const listOf = (value: JsonValue): JsonObject[] => (Array.isArray(value) ? (value as JsonObject[]) : []);

export interface Difference {
  readonly key: string;
  readonly wanted?: JsonObject;
  readonly current?: JsonObject;
}

/** What is to be set and what is to go, in one order. */
export function differences(wanted: JsonValue, current: JsonValue, keyOf: (item: JsonObject) => string): Difference[] {
  const [want, have] = [wanted, current].map((list) => new Map(listOf(list as JsonValue).map((item) => [keyOf(item), item]))) as [Map<string, JsonObject>, Map<string, JsonObject>];
  return [...new Set([...have.keys(), ...want.keys()])].sort().flatMap((key) => {
    const [next, now] = [want.get(key), have.get(key)];
    return next && now && same(next, now) ? [] : [{ key, ...(next ? { wanted: next } : {}), ...(now ? { current: now } : {}) }];
  });
}

/** Carries out a change of a kind that has its own approval, under the approval of the whole. */
export async function carryOut(kind: Pick<ChangeKind, 'subjectOf'> & { apply(scope: TenantScope, change: never): Promise<void> }, { scope, actor, by, changeId }: Acting, payload: JsonObject): Promise<void> {
  await kind.apply(scope, { id: changeId, subject: kind.subjectOf(payload), payload, appliedBy: actor, by } as never);
}
