/** Runs of workflows on the stand-ins of the harness: a workflow, a run of it that somebody began, and time that passes. */
import { ErrorCodes, PlatformError, cryptoRegistry, tenantScope, type ActionOutcome, type JsonObject, type JsonValue, type PackRegistryPort, type Principal } from '@ameen/kernel';
import type { AgentRuntime, RuntimeOptions } from '../src/index.js';
import { loadPackView } from '../src/pack-view.js';
import { RunStore, type Held } from '../src/runs/store.js';
import type { RunRecord } from '../src/runs/types.js';
import { digestOf } from '../src/runs/values.js';
import { ACTIONS, SECTIONS, harness, type Harness, type HarnessOptions } from './harness.js';

export const SHOP = tenantScope('demo-shop');
export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;
export const LEASE = 120_000;

/** Pausing an order: above 200 staff decide, the customer is told, and it is open until the parcel is back. */
export const PAUSE = {
  id: 'pause', pack: 'shop', title: { en: 'Pause a delivery', ar: 'إيقاف التوصيل' }, start: 'which', patterns: ['\\bpause .{0,20}delivery\\b'],
  steps: [
    { id: 'which', kind: 'ask', slots: [{ name: 'order', type: 'string', required: true, description: 'The order.', prompt: { en: 'Which order?', ar: 'أي طلب؟' } }, { name: 'extra', type: 'string', required: false, description: 'Anything else.', prompt: { en: 'Anything else?' } }], next: 'look' },
    { id: 'look', kind: 'action', action: 'orders.status', arguments: { order: { from: '/which/order' } }, next: 'size', onFailure: 'person' },
    { id: 'size', kind: 'branch', cases: [{ from: '/look/total', op: 'gt', value: 200, next: 'ok' }], next: 'do' },
    { id: 'ok', kind: 'approval', covers: 'do', within: '48h', next: 'do', onRefused: 'refused', onExpired: 'late' },
    { id: 'do', kind: 'action', action: 'orders.pause', arguments: { order: { from: '/which/order' } }, next: 'tell', onFailure: 'person' },
    { id: 'tell', kind: 'notify', action: 'orders.note', arguments: { note: { value: 'paused' } }, next: 'back' },
    { id: 'back', kind: 'wait', event: 'parcel-back', within: '3d', next: 'done', onExpired: 'late' },
    { id: 'done', kind: 'end', text: { en: 'The parcel is back.', ar: 'عاد الطرد.' } },
    { id: 'refused', kind: 'end', text: { en: 'Staff did not agree.', ar: 'لم يوافق الموظفون.' } },
    { id: 'late', kind: 'end', text: { en: 'It took too long.', ar: 'استغرق الأمر وقتاً طويلاً.' } },
    { id: 'person', kind: 'handoff', queue: 'service', text: { en: 'A colleague will help.', ar: 'سيساعدك أحد الزملاء.' } },
  ],
};

const rows = (name: string): JsonObject[] => SECTIONS[name] as unknown as JsonObject[];
const AGENTS = rows('agents').map((agent) => (agent['id'] === 'orders' ? { ...agent, subAgents: [...(agent['subAgents'] as JsonObject[]), { id: 'pauses', displayName: { en: 'Pauses' }, routing: { patterns: ['pause'], weight: 2 }, actions: ['orders.pause'] }] } : agent));
const TOOLS = rows('tools').map((tool) => (tool['actionId'] === 'orders.note' ? { ...tool, notifies: true } : tool));
export const sectionsWith = (flows: readonly object[]): Record<string, JsonValue> => ({ agents: AGENTS as unknown as JsonValue, tools: [...TOOLS, { actionId: 'orders.pause', slotHints: { order: { patterns: [{ pattern: '\\b([a-z]{2}-\\d{3,6})\\b' }] } } }] as unknown as JsonValue, workflows: flows as unknown as JsonValue });

export const staff = (id: string, changes: Partial<Principal> = {}): Principal => ({ kind: 'staff', id, tenantId: 'demo-shop', authLevel: 'authenticated', roles: [], scopes: [], authenticatedAt: '2026-12-24T08:00:00.000Z', ...changes }) as unknown as Principal;

export interface RunBench extends Harness {
  readonly store: RunStore;
  /** What the packs say now. Tests change it. */
  readonly sections: Record<string, JsonValue>;
  /** Permissions asked for, and whom they are refused to. */
  readonly denied: Set<string>;
  begin(flow: string, changes?: Partial<RunRecord>): Promise<Held>;
  look(runtime?: AgentRuntime): Promise<string>;
  run(): Promise<RunRecord>;
  /** The digest of an action with its values, as the customer and staff see it. */
  digest(action: string, args: JsonObject): string;
  /** Does every job of the queue of runs that is due, until none is. */
  jobs(runtime?: AgentRuntime): Promise<void>;
}

export function runBench(flows: readonly object[] = [PAUSE], options: HarnessOptions = {}): RunBench {
  const sections = { ...SECTIONS, ...sectionsWith(flows), ...options.sections };
  const denied = new Set<string>();
  const packs = {
    packs: async () => [{ id: 'shop', version: '1.0.0', verified: true }], actions: async () => ACTIONS, action: async (_scope: unknown, id: string) => ACTIONS.find((one) => one.id === id), defaultBinding: async () => undefined,
    section: async (_scope: unknown, name: string) => (sections[name] === undefined ? undefined : { name, version: '1', content: sections[name] }),
  } as unknown as PackRegistryPort;
  const identity: RuntimeOptions['identity'] = { authorize: async (_scope, principal, permission) => { if (denied.has(`${principal.id}:${permission}`)) throw new PlatformError(ErrorCodes.FORBIDDEN); } };
  const h = harness({ ...options, runtime: { packs, identity, ...options.runtime } });
  const store = new RunStore({ ...h.storage, crypto: cryptoRegistry, now: () => h.clock.now(), holder: 'somebody', leaseMs: LEASE });
  let runId = 'run_1';
  const look = (runtime = h.runtime): Promise<string> => runtime.runs.look(SHOP, { runId });
  return {
    ...h, store, sections, denied, look,
    async begin(flow, changes = {}) {
      const view = await loadPackView(packs, SHOP);
      const pinned = view.flows.find(({ id }) => id === flow);
      if (!pinned) throw new Error(`no workflow ${flow}`);
      runId = changes.id ?? runId;
      const at = new Date(h.clock.now()).toISOString();
      const fresh: RunRecord = { id: runId, flow: { ...pinned, packVersion: '1.0.0' }, customerId: 'cust-7', level: 'authenticated', locale: 'en', persons: ['cust-7'], startedAt: at, at: pinned.start, taken: 0, history: [], waitsFor: 'nobody', endedAt: '', values: {}, decisions: [], events: [], said: [], receipts: [], ...changes };
      const held = await store.create(SHOP, fresh, undefined);
      return store.leave(SHOP, held, held.record);
    },
    async run() {
      const held = await store.read(SHOP, runId);
      if (!held) throw new Error('the run is gone');
      return held.record;
    },
    digest: (action, args) => digestOf(cryptoRegistry, ACTIONS.find(({ id }) => id === action) ?? { id: action, version: '1' }, args),
    async jobs(runtime = h.runtime) {
      for (let count = 0; ; count += 1) {
        const index = h.storage.looks.findIndex(({ at }) => at <= h.clock.now());
        if (index < 0) return;
        if (count > 200) throw new Error('the jobs of the runs do not end');
        const [job] = h.storage.looks.splice(index, 1);
        await runtime.runs.look(SHOP, { runId: job?.runId ?? '', at: job?.at ?? 0 });
      }
    },
  };
}

/** The question of the gateway as one for a second person, as policy may want it. */
export function second(asked: ActionOutcome | Promise<ActionOutcome>, expiresAt: number): ActionOutcome {
  if (!('status' in asked) || asked.status !== 'confirmation_required') throw new Error('the gateway did not ask');
  const { confirmation } = asked;
  return { ...asked, confirmation: { ...confirmation, expiresAt: new Date(expiresAt).toISOString(), summary: { ...confirmation.summary, props: { dualControl: true } } } };
}
