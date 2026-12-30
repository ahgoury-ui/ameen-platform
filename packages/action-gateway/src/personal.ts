/**
 * What the gateway keeps about a customer: the record of each request with its masked result, and
 * the actions that wait for a yes, with their arguments. Both go by themselves; an index names them
 * by person, so that they can be given out and erased before that. A write whose outcome nobody
 * knows stays, because somebody has to find out what became of it.
 */
import { ErrorCodes, createPersonIndex, personKey, tenantIdOf, type DataSubjectSource, type ErasurePort, type JsonObject, type PersonIndex, type TenantScope } from '@ameen/kernel';
import { fail, isRecord } from './common.js';
import { PENDING, type PendingAction } from './confirmation.js';
import { REQUESTS } from './requests.js';
import { nameFor } from './receipts.js';
import type { Deps } from './types.js';
import { UNFINISHED, noteOf, shownOf } from './unfinished.js';

/** Key-value namespace: key of a person, and `r` for a request or `p` for a pending action, to where it is kept. */
export const PERSON_ACTIONS = 'actions.persons';
export type Kind = 'r' | 'p';
/** Asked when it is needed: confirmations and this file use each other. */
const keptIn = (kind: Kind): string => (kind === 'r' ? REQUESTS : PENDING);

const indexOf = (deps: Pick<Deps, 'storage' | 'crypto'>): PersonIndex => createPersonIndex(deps.storage.kv, deps.crypto, PERSON_ACTIONS);

/** For whom a call to the gateway may keep something, and since when that is known. */
export interface About {
  readonly customerId?: string;
  readonly stamp?: string;
}

/** Rejects with `conflict` while the customer is being erased. A caller that is itself older than this call says since when with a stamp of its own. */
export async function aboutOf({ erasures }: Pick<Deps, 'erasures'>, scope: TenantScope, customerId: string | undefined, given: string | undefined): Promise<About> {
  if (customerId === undefined) return {};
  const stamp = given ?? (await erasures?.stamp(scope, customerId));
  return { customerId, ...(stamp === undefined ? {} : { stamp }) };
}

/** Before something about the customer is kept: from here on it is found by whom it is about. */
export async function note(deps: Deps, scope: TenantScope, { customerId }: About, kind: Kind, key: string, ttlMs: number): Promise<void> {
  if (customerId !== undefined) await indexOf(deps).add(scope, customerId, `${kind}.${key}`, { ttlMs });
}

/**
 * After the thing a note was written for could not be kept: the note goes, unless something is kept
 * under the key all the same, by this call or by another with the same key. The note is taken away
 * first and put back when something is found, so that what is kept is not left without one; when
 * the store does not answer, the note stays and goes by itself, at its time.
 */
export async function takeBack(deps: Deps, scope: TenantScope, { customerId }: About, kind: Kind, key: string, ttlMs: number): Promise<void> {
  if (customerId === undefined) return;
  const index = indexOf(deps);
  try {
    if ((await deps.storage.kv.get(scope, keptIn(kind), key)) !== undefined) return;
    await index.remove(scope, customerId, `${kind}.${key}`);
    if ((await deps.storage.kv.get(scope, keptIn(kind), key)) !== undefined) await index.add(scope, customerId, `${kind}.${key}`, { ttlMs });
  } catch {
    // Nothing can be found out now.
  }
}

/**
 * After it was kept: whether it may stay. Otherwise the call rejects with `conflict`, and what it kept
 * itself (`mine`) is taken back. The note goes with the thing it names, and not before it.
 */
export async function mayStay(deps: Deps, scope: TenantScope, { customerId, stamp }: About, kind: Kind, key: string, mine = true): Promise<void> {
  if (customerId === undefined || stamp === undefined) return;
  try {
    await (deps.erasures as ErasurePort).holds(scope, customerId, stamp);
  } catch (error) {
    const { kv } = deps.storage;
    const gone = async (): Promise<boolean> => (mine ? (await kv.delete(scope, keptIn(kind), key), true) : (await kv.get(scope, keptIn(kind), key)) === undefined);
    // What cannot be taken back now is found by its note.
    if (await gone().catch(() => false)) await indexOf(deps).remove(scope, customerId, `${kind}.${key}`).catch(() => undefined);
    throw error;
  }
}

function seenOf(deps: Deps, scope: TenantScope, kind: Kind, value: JsonObject): JsonObject {
  if (kind === 'r') return { kind: 'request', state: value['state'] ?? null, createdAt: value['createdAt'] ?? null, outcome: withoutToken(value['outcome']) };
  const { action, args, state, createdAt, expiresAt, sessionId } = value as unknown as PendingAction;
  return { kind: 'waiting', action: action as unknown as JsonObject, args, state, createdAt, expiresAt, sessionId: nameFor(deps, tenantIdOf(scope), sessionId) };
}

/** An outcome that asks for a confirmation is stored without its token already; this holds should that ever change. */
function withoutToken(outcome: unknown): JsonObject | null {
  if (!isRecord(outcome)) return null;
  const { confirmation: _confirmation, ...rest } = outcome as JsonObject;
  return rest;
}

export function actionsSource(deps: Deps): DataSubjectSource {
  const { kv } = deps.storage;
  const index = indexOf(deps);
  const placeOf = (name: string): { readonly kind: Kind; readonly key: string } => {
    const kind = name.slice(0, 1);
    if (kind !== 'r' && kind !== 'p') throw fail(ErrorCodes.INTEGRITY_FAILED, 'person_index_unreadable');
    return { kind, key: name.slice(2) };
  };
  /** The thing an index entry names, when it is there and is theirs. A key that somebody else used again makes an entry, and no more. */
  const theirs = async (scope: TenantScope, subjectId: string, { kind, key }: ReturnType<typeof placeOf>): Promise<JsonObject | undefined> => {
    const value = (await kv.get<JsonObject>(scope, keptIn(kind), key))?.value;
    return value && (kind === 'r' ? value['person'] === personKey(deps.crypto, scope, subjectId) : value['customerId'] === subjectId) ? value : undefined;
  };
  return {
    name: 'actions',
    async collect(scope, subjectId) {
      const found: JsonObject[] = [];
      for (const place of (await index.names(scope, subjectId)).map(placeOf)) {
        const value = await theirs(scope, subjectId, place);
        if (value) found.push(seenOf(deps, scope, place.kind, value));
      }
      return found;
    },
    async erase(scope, subjectId) {
      let erased = 0;
      for (const name of await index.names(scope, subjectId)) {
        const place = placeOf(name);
        if ((await theirs(scope, subjectId, place)) && (await kv.delete(scope, keptIn(place.kind), place.key))) erased += 1;
        await index.remove(scope, subjectId, name);
      }
      return erased;
    },
  };
}

/** Writes nobody knows the outcome of. There are few, so they are looked through. */
export function unfinishedSource(deps: Deps): DataSubjectSource {
  const { kv } = deps.storage;
  return {
    name: 'unfinished-actions',
    retainedBecause: 'a change in the tenant\'s system whose outcome nobody knows is kept until staff have found out and recorded it',
    async collect(scope, subjectId) {
      const found: JsonObject[] = [];
      let cursor: string | undefined;
      do {
        const page = await kv.list(scope, UNFINISHED, { limit: 200, ...(cursor === undefined ? {} : { cursor }) });
        for (const { key, value } of page.items) {
          const held = noteOf(value);
          const { actor } = held?.envelope ?? {};
          if (!held || (actor?.id !== subjectId && actor?.onBehalfOf?.id !== subjectId)) continue;
          // What is known of it now, read and not guessed: a damaged record of its request is said, and a store that does not answer rejects.
          const shown = await shownOf(deps, scope, key, held);
          if (shown) found.push(shown as unknown as JsonObject);
        }
        cursor = page.cursor;
      } while (cursor !== undefined);
      return found;
    },
  };
}
