/** The turn engine on the real packs and the real modules below it, for tests. */
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import type { ActionGatewayPort, ActionRequest, ConfirmationSubmission, JsonValue, ModelPort, ModelRequest, StoragePort, TenantId, TurnInput, TurnRequest, TurnResponse, TurnTrace } from '@ameen/kernel';
import type { AgentRuntime } from '@ameen/agent-runtime';
import { PACK_HOOKS } from '../../packs/hooks.js';
import { createRuntimeWorld } from '../lib/runtime-world.mjs';
import { repoRoot } from './helpers.js';

export type WorldOptions = Omit<Parameters<typeof createRuntimeWorld>[0], 'packsDir' | 'hooks' | 'packIds'> & { readonly packIds?: readonly string[] };
export type World = Awaited<ReturnType<typeof createRuntimeWorld>>;

export async function worldOf(t: TestContext, options: WorldOptions = {}): Promise<World> {
  const world = await createRuntimeWorld({ packsDir: join(repoRoot, 'packs'), hooks: PACK_HOOKS, packIds: ['bank'], ...options });
  t.after(() => world.close());
  return world;
}

export const CUSTOMER = { id: 'cust-7', authLevel: 'step_up' } as const;

export function requestOf(world: World, say: string | TurnInput, changes: Partial<TurnRequest> = {}, pack = 'bank'): TurnRequest {
  const input: TurnInput = typeof say === 'string' ? { kind: 'text', text: say } : say;
  return { tenantId: world.tenant(pack).id as TenantId, sessionId: 's-1', customer: CUSTOMER, channel: { kind: 'web' }, locale: 'en', input, receivedAt: new Date(world.clock.now()).toISOString(), ...changes };
}

export interface Told {
  readonly response: TurnResponse;
  readonly trace: TurnTrace | undefined;
}

/** One message to the engine, and how it was handled. */
export async function tell(world: World, say: string | TurnInput, changes: Partial<TurnRequest> = {}, runtime: AgentRuntime = world.runtime, pack = 'bank'): Promise<Told> {
  const request = requestOf(world, say, changes, pack);
  const response = await runtime.run(world.scope(pack), request);
  return { response, trace: await runtime.trace(world.scope(pack), request.sessionId, response.turnId) };
}

export const press = (slot: string, value: JsonValue): TurnInput => ({ kind: 'ui_action', actionId: 'fill', value: { slot, value } });

/** The action gateway, with everything that is asked of it written down, and its answers open to change. */
export function watched(log: { requests: ActionRequest[]; confirmations: ConfirmationSubmission[] }, change?: (request: ActionRequest, outcome: Awaited<ReturnType<ActionGatewayPort['request']>>) => Awaited<ReturnType<ActionGatewayPort['request']>>) {
  return (gateway: ActionGatewayPort): ActionGatewayPort => ({
    async request(scope, request) {
      log.requests.push(request);
      const outcome = await gateway.request(scope, request);
      return change ? change(request, outcome) : outcome;
    },
    async confirm(scope, submission) {
      log.confirmations.push(submission);
      return gateway.confirm(scope, submission);
    },
    lookup: (scope, query) => gateway.lookup(scope, query),
    withdraw: (scope, request) => gateway.withdraw(scope, request),
  });
}

/** A model port that writes every call down before the real gateway gets it. */
export function listening(calls: ModelRequest[], model: ModelPort): Pick<ModelPort, 'generate'> {
  return { generate: (scope, request) => (calls.push(request), model.generate(scope, request)) };
}

export class Crash extends Error {}

/**
 * A store that stops for good at its nth write, as the store of a node whose process died: the
 * write does not happen, and nothing after it does. With `ofTheTurn`, the writes by which a turn is
 * found again by its person and the place of its answer are not counted, so that a number names the
 * same step of the turn whatever is noted beside it.
 */
export function dying(storage: StoragePort, at: number, count: 'all' | 'ofTheTurn' = 'all'): { readonly storage: StoragePort; readonly writes: () => number; readonly dead: () => boolean } {
  let writes = 0;
  let dead = false;
  // A plain object and no proxy: the store's own objects are frozen.
  const noted = ([, namespace, , value]: readonly unknown[]): boolean => String(namespace).startsWith('runtime.person_') || (namespace === 'runtime.results' && Object.keys(value as object).length === 0);
  const guard = <T extends object>(target: T, writing: readonly string[]): T => {
    const names = new Set<string>();
    for (let from: object | null = target; from && from !== Object.prototype; from = Object.getPrototypeOf(from) as object | null) for (const name of Object.getOwnPropertyNames(from)) names.add(name);
    const made: Record<string, unknown> = {};
    for (const name of names) {
      const value = (target as Record<string, unknown>)[name];
      if (typeof value !== 'function' || name === 'constructor') continue;
      made[name] = (...args: unknown[]) => {
        if (!dead && writing.includes(name) && !(count === 'ofTheTurn' && name === 'set' && noted(args)) && (writes += 1) === at) dead = true;
        if (dead) return Promise.reject(new Crash('the node stopped'));
        return (value as (...all: unknown[]) => unknown).apply(target, args);
      };
    }
    return made as T;
  };
  const wrapped = { documents: guard(storage.documents, ['put', 'delete']), vectors: storage.vectors, blobs: storage.blobs, kv: guard(storage.kv, ['set', 'delete', 'increment']), events: guard(storage.events, ['append', 'trim']), jobs: guard(storage.jobs, ['enqueue', 'complete', 'fail']) } as StoragePort;
  return { storage: wrapped, writes: () => writes, dead: () => dead };
}
