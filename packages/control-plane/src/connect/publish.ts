/**
 * A finished draft put into force by a second person, as one change. The change names a plan by its
 * digest: what every part of the configuration it touches will be, and what each was when it was
 * asked for. Whoever asks and whoever approves must hold what each part needs alone, and see the
 * whole content; it is applied only over exactly what they saw. The tenant's own actions come last,
 * so no agent can choose one before what it runs on is there. A plan holds the configuration and who
 * prepared it, and goes when nobody waits for it any more. Decision 0069.
 */
import { ErrorCodes, PlatformError, canonicalJson, currentTenant, isPlatformError, isoTimestamp, type JsonObject, type JsonValue, type Principal, type TenantScope } from '@ameen/kernel';
import type { ChangeKind, ChangeRequest } from '@ameen/policy';
import type { Call } from '../route.js';
import type { Part } from '../bundle/part.js';
import { differences, same } from '../bundle/part.js';
import { actorOf, allOf, type ControlPlaneDeps } from '../deps.js';
import { invalid } from '../input.js';
import { digestText, only } from '../kinds.js';
import { CUT_OFF_MS, waitingChanges } from '../waiting.js';
import { TOUCHED, type State, type TouchedPart } from './compile.js';
import { plain } from './draft.js';

export const CONNECT_KIND = 'connect.publish';
const PLANS = 'connect.plans';
const DIGEST = /^sha-256:[A-Za-z0-9_-]{43}$/;
const KEYS: Readonly<Record<TouchedPart, string | undefined>> = { connectors: 'id', policies: undefined, bindings: 'id', channel: undefined, overlays: 'pack' };

export interface Plan {
  readonly draft: string;
  /** For the person who decides: each action with what it calls, what was changed about the proposal, and what customers are asked and shown. */
  readonly summary: JsonObject;
  /** Only the parts that change, whole. */
  readonly wanted: Partial<State>;
  /** The digest of each of them as it was. */
  readonly over: Readonly<Record<string, string>>;
  /** The packs of the tenant when it was asked for: the first rules of a tenant are for all of them. */
  readonly packs?: readonly string[];
}

export interface Publishing {
  readonly kind: ChangeKind;
  state(scope: TenantScope): Promise<State>;
  /** Keeps the plan and returns the content of the change to submit. `conflict` when it would change nothing. */
  plan(scope: TenantScope, draft: string, summary: JsonObject, state: State, wanted: State): Promise<JsonObject>;
  /** The summary, and for each part what differs, as far as the caller may read that part. Nothing once the plan is gone. */
  content(call: Pick<Call, 'scope' | 'holds'>, payload: JsonObject): Promise<readonly object[] | undefined>;
  /** Removes the plan of a request that is over, unless another request is for the same. */
  release(scope: TenantScope, change: Pick<ChangeRequest, 'kind' | 'payload'>): Promise<void>;
  /** Removes every plan no request waits for any more: refused, run out, carried out, or never asked for. Returns how many went. */
  tidy(scope: TenantScope): Promise<number>;
}

const conflict = (detail: string): PlatformError => new PlatformError(ErrorCodes.CONFLICT, `control plane: ${detail}`);

const idOf = (plan: string): string => plan.slice('sha-256:'.length);

type Mine = Part & { readonly name: TouchedPart };

/** Reads a plan back, and says what of it is still to be done and who may do it. */
function planReader({ storage: { documents }, identity, crypto }: ControlPlaneDeps, parts: readonly Mine[]) {
  const digest = (value: unknown): string => digestText({ crypto }, value ?? null);
  const read = (payload: JsonObject): { readonly draft: string; readonly plan: string } => {
    only(payload, 'draft', 'plan');
    const { draft, plan } = payload;
    if (typeof draft !== 'string' || typeof plan !== 'string' || !DIGEST.test(plan) || draft.length > 128) throw invalid('this is not a change of this kind');
    return { draft, plan };
  };
  const load = async (scope: TenantScope, payload: JsonObject): Promise<Plan> => {
    const { plan } = read(payload);
    const stored = (await documents.get<JsonObject>(scope, PLANS, idOf(plan)))?.value['plan'];
    if (stored === undefined) throw new PlatformError(ErrorCodes.NOT_FOUND, 'control plane: there is no such plan');
    if (digest(stored) !== plan) throw new PlatformError(ErrorCodes.INTEGRITY_FAILED, 'control plane: the plan is not what was asked for');
    return stored as unknown as Plan;
  };
  /** Each part that is still to change, with what it is now. One that is as wanted already was done by an attempt that was cut off. */
  const pending = async (scope: TenantScope, { wanted, over, packs = [] }: Plan): Promise<readonly (readonly [Part, JsonValue, JsonValue])[]> => {
    if (canonicalJson([...packs]) !== canonicalJson([...currentTenant().packIds])) throw conflict('the packs of this tenant were changed since this was asked for');
    const found: (readonly [Part, JsonValue, JsonValue])[] = [];
    for (const part of parts) {
      const next = wanted[part.name];
      if (next === undefined) continue;
      const now = await part.collect(scope);
      if (same(now, next)) continue;
      if (digest(now) !== over[part.name]) throw conflict(`${part.name} was changed since this was asked for`);
      found.push([part, next, now]);
    }
    return found;
  };
  const allowed = async (scope: TenantScope, who: Principal, plan: Plan, as: 'maker' | 'checker'): Promise<void> => {
    for (const part of parts) if (plan.wanted[part.name] !== undefined) await identity.authorize(scope, who, part[as]);
    for (const [part, next, now] of await pending(scope, plan)) await part.permits?.(scope, who, next, now, as);
  };
  return { digest, read, load, pending, allowed };
}

/** What becomes of plans nobody waits for. */
function planKeeper(deps: ControlPlaneDeps, read: (payload: JsonObject) => { readonly plan: string }): Pick<Publishing, 'release' | 'tidy'> {
  const { clock, storage: { documents } } = deps;
  const needed = async (scope: TenantScope): Promise<ReadonlySet<string>> => new Set((await waitingChanges(deps, scope)).filter(({ kind }) => kind === CONNECT_KIND).map(({ payload }) => idOf(read(payload).plan)));
  // Asked for again in this moment, it has another version and stays.
  const remove = (scope: TenantScope, id: string, version: number): Promise<boolean> => documents.delete(scope, PLANS, id, { ifVersion: version }).catch(() => false);
  return {
    async release(scope, { kind, payload }) {
      if (kind !== CONNECT_KIND) return;
      const id = idOf(read(payload).plan);
      const found = await documents.get<JsonObject>(scope, PLANS, id);
      if (found && !(await needed(scope)).has(id)) await remove(scope, id, found.version);
    },
    async tidy(scope) {
      const kept = await allOf((cursor) => documents.query<JsonObject>(scope, PLANS, { limit: 20, ...(cursor === undefined ? {} : { cursor }) }));
      if (kept.length === 0) return 0;
      const waited = await needed(scope);
      let gone = 0;
      for (const { id, value, version } of kept) {
        if (waited.has(id) || clock.now() - Date.parse(String(value['at'])) < CUT_OFF_MS) continue;
        if (await remove(scope, id, version)) gone += 1;
      }
      return gone;
    },
  };
}

export function createPublishing(deps: ControlPlaneDeps, all: readonly Part[]): Publishing {
  const { documents } = deps.storage;
  const parts = TOUCHED.map((name) => all.find((part) => part.name === name) as Mine);
  const { digest, read, load, pending, allowed } = planReader(deps, parts);
  return Object.freeze({
    kind: {
      kind: CONNECT_KIND, proposePermission: 'config.propose', approvePermission: 'config.approve', breakGlass: false,
      subjectOf: (payload: JsonObject) => `connection:${read(payload).draft}`,
      permits: async (scope: TenantScope, who: Principal, payload: JsonObject, as: 'maker' | 'checker') => allowed(scope, who, await load(scope, payload), as),
      async apply(scope: TenantScope, { id, payload, by }: Parameters<ChangeKind['apply']>[1]) {
        const plan = await load(scope, payload);
        await allowed(scope, by, plan, 'maker');
        for (const [part, next, now] of await pending(scope, plan)) await part.apply({ scope, by, actor: actorOf(by), changeId: id, platform: false, keeps: () => undefined }, next, now);
      },
    } satisfies ChangeKind,
    ...planKeeper(deps, read),
    state: async (scope: TenantScope) => Object.fromEntries(await Promise.all(parts.map(async (part) => [part.name, await part.collect(scope)] as const))) as State,
    async plan(scope: TenantScope, draft: string, summary: JsonObject, state: State, wanted: State) {
      const changed = TOUCHED.filter((name) => !same(state[name], wanted[name]));
      if (changed.length === 0) throw conflict('everything in this draft is in force already');
      const plan = plain({ draft, summary, packs: currentTenant().packIds, wanted: Object.fromEntries(changed.map((name) => [name, wanted[name]])), over: Object.fromEntries(changed.map((name) => [name, digest(state[name])])) }) as JsonObject;
      const key = digest(plan);
      await documents.put(scope, PLANS, idOf(key), { at: isoTimestamp(deps.clock), plan });
      return { draft, plan: key };
    },
    async content({ scope, holds }: Pick<Call, 'scope' | 'holds'>, payload: JsonObject) {
      const plan = await load(scope, payload).catch((error: unknown) => {
        if (isPlatformError(error) && error.code === ErrorCodes.NOT_FOUND) return undefined;
        throw error;
      });
      if (!plan) return undefined;
      const shown = await Promise.all(parts.filter(({ name }) => plan.wanted[name] !== undefined).map(async (part) => {
        if (!holds(part.reader)) return [{ part: part.name }];
        const [next, now, key] = [plan.wanted[part.name] as JsonValue, await part.collect(scope), KEYS[part.name]];
        if (key === undefined) return same(next, now) ? [] : [{ part: part.name, current: now, wanted: next }];
        const items = differences(next, now, (item) => String(item[key]));
        return [{ part: part.name, current: items.flatMap((item) => (item.current ? [item.current] : [])), wanted: items.flatMap((item) => (item.wanted ? [item.wanted] : [])) }];
      }));
      return [{ part: 'summary', current: null, wanted: plan.summary }, ...shown.flat()];
    },
  } satisfies Publishing);
}
