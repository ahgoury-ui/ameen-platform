/** A runtime of a tenant with queues, for the tests of cases that people answer. */
import { cryptoRegistry, tenantScope, type JsonObject } from '@ameen/kernel';
import { checkHandoff, type HandoffSettings } from '../src/cases/settings.js';
import { CaseStore } from '../src/cases/store.js';
import type { CaseState } from '../src/cases/types.js';
import type { AgentRuntime } from '../src/index.js';
import type { Harness, HarnessOptions } from './harness.js';
import { PAUSE, runBench, type RunBench } from './runs-kit.js';

export const SHOP = tenantScope('demo-shop');
export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;
export const QUEUES: JsonObject = { standard: 'service', queues: [{ name: 'service', title: { en: 'Customer service', ar: 'خدمة العملاء' } }, { name: 'returns', title: { en: 'Returns', ar: 'المرتجعات' } }] };

/** Names queues, as a change that two people agreed to does. */
export async function named(runtime: AgentRuntime, given: JsonObject | null = QUEUES): Promise<HandoffSettings | null> {
  const settings = checkHandoff(given, ['en', 'ar']);
  await runtime.handoff.set(SHOP, settings, { actor: { kind: 'staff', id: 'staff-admin' }, changeId: 'chg_1', replaces: (await runtime.handoff.get(SHOP)).version });
  return settings;
}

export interface CaseBench extends RunBench {
  /** Does every job of the queue of cases that is due, until none is. */
  work(runtime?: AgentRuntime): Promise<void>;
  readonly cases: CaseStore;
  /** The one case there is. */
  only(): Promise<CaseState>;
  all(): Promise<readonly CaseState[]>;
}

export const casesOver = (h: Harness): Pick<CaseBench, 'cases' | 'only' | 'all'> => {
  const cases = new CaseStore({ ...h.storage, crypto: cryptoRegistry, now: () => h.clock.now() });
  const all = async (): Promise<readonly CaseState[]> => {
    const { rows } = await cases.rows(SHOP, { orderBy: { field: 'since', direction: 'asc' } });
    return (await Promise.all(rows.map(({ id }) => cases.read(SHOP, id)))).filter((state) => state !== undefined);
  };
  return {
    cases, all,
    async only() {
      const [one, ...more] = await all();
      if (!one || more.length > 0) throw new Error(`there are ${more.length + (one ? 1 : 0)} cases`);
      return one;
    },
  };
};

export async function caseBench(options: HarnessOptions = {}, flows: readonly object[] = [PAUSE], queues: JsonObject | null = QUEUES): Promise<CaseBench> {
  const bench = runBench(flows, options);
  if (queues) await named(bench.runtime, queues);
  return {
    ...bench, ...casesOver(bench),
    async work(runtime = bench.runtime) {
      for (let count = 0; ; count += 1) {
        const index = bench.storage.caseJobs.findIndex(({ at }) => at <= bench.clock.now());
        if (index < 0) return;
        if (count > 300) throw new Error('the jobs of the cases do not end');
        const job = bench.storage.caseJobs[index];
        await runtime.desk.look(SHOP, job?.payload as { caseId: string; at: number });
        // As in the real store, it is there with its key until it is done.
        bench.storage.caseJobs.splice(bench.storage.caseJobs.indexOf(job as never), 1);
      }
    },
  };
}

/** The gateway sends a cancelled order to a person. */
export const ESCALATES: HarnessOptions = { outcome: (request, executed) => (request.actionId === 'orders.note' ? { status: 'escalated', receiptId: `rcpt-esc-${request.idempotencyKey.slice(-4)}`, queue: 'returns' } : executed()) };

/** What a member of staff does with the one case, written as the case has it. */
export const byStaff = (h: Pick<Harness, 'clock'> & Pick<CaseBench, 'cases' | 'only'>) => {
  const at = (): string => new Date(h.clock.now()).toISOString();
  return {
    take: async () => h.cases.add(SHOP, await h.only(), { type: 'taken', data: { at: at(), by: 'staff-sara', persons: ['staff-sara'], record: 1 } }),
    async write(text: string, level?: 'anonymous' | 'authenticated' | 'step_up') {
      const state = await h.only();
      return h.cases.add(SHOP, state, { type: 'line', data: { key: `w:${state.sequence}`, from: 'staff', text, at: at(), level: level ?? state.level, by: 'staff-sara' } });
    },
    end: async (end: 'solved' | 'to_assistant' = 'solved') => h.cases.add(SHOP, await h.only(), { type: 'closed', data: { at: at(), end, record: 1 } }),
  };
};
