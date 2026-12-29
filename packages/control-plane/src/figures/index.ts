/** The figures of a tenant for its own staff: what models cost and how conversations went, by the day. */
import type { Clock, StoragePort, TenantScope } from '@ameen/kernel';
import { USAGE_STREAM, dayAt, type ModelGateway } from '@ameen/model-gateway';
import type { Trust } from '@ameen/trust';
import { costsOf, type Costs } from './costs.js';
import { createFold, dayBefore } from './fold.js';
import { MEASURES, NOTHING, plus, qualitySource, type Counts } from './quality.js';
import { usageSource } from './usage.js';

/** Counted when somebody looks: what came in since the last round. */
const LOOK_PAGES = 4;
/** Counted for one tenant in one round of the server's caretaker. */
const ROUND_PAGES = 40;

interface Shares {
  /** Messages of customers, those that were asked something back among them. */
  readonly turns: number;
  /** Of the messages that came to an end, from 0 to 1. Absent when there was none. */
  readonly answeredShare?: number;
  readonly handedOffShare?: number;
}
export interface Quality {
  readonly timeZone: string;
  readonly complete: boolean;
  readonly total: Counts & Shares;
  /** Newest first. */
  readonly days: readonly (Counts & Shares & { readonly day: string })[];
}
export interface Figures {
  costs(scope: TenantScope, days: number): Promise<Costs>;
  quality(scope: TenantScope, days: number): Promise<Quality>;
  /** One round: counts what came in, and removes days that are too old. */
  tend(scope: TenantScope): Promise<void>;
}
export interface FiguresDeps {
  readonly storage: Pick<StoragePort, 'kv' | 'documents' | 'events'>;
  readonly trust: { readonly ledger: Pick<Trust['ledger'], 'read'> };
  readonly models: Pick<ModelGateway, 'usage' | 'settings' | 'spent'>;
  readonly clock: Clock;
}

function shared(counts: Counts): Counts & Shares {
  const ended = counts.answered + counts.handedOff + counts.refused + counts.failed;
  const own = Object.fromEntries(MEASURES.map((one) => [one, counts[one]])) as unknown as Counts;
  return { ...own, turns: ended + counts.asked, ...(ended === 0 ? {} : { answeredShare: counts.answered / ended, handedOffShare: counts.handedOff / ended }) };
}

export function createFigures({ storage, trust, models, clock }: FiguresDeps): Figures {
  const usage = createFold(storage, usageSource(models.usage, async (scope) => (await storage.events.bounds(scope, USAGE_STREAM)).last));
  const quality = createFold(storage, qualitySource(trust.ledger));
  /** Days begin where those of the budget do, so that what a day cost can be held against what it may cost. */
  async function around(scope: TenantScope) {
    const { budgets } = (await models.settings.get(scope)).settings;
    return { budgets, now: clock.now(), zone: budgets === 'unlimited' ? 'UTC' : (budgets.timeZone ?? 'UTC') };
  }

  return {
    async costs(scope, days) {
      const { budgets, now, zone } = await around(scope);
      const { complete } = await usage.refresh(scope, { now, zone, pages: LOOK_PAGES });
      const found = await usage.days(scope, dayBefore(dayAt(now, zone), days - 1));
      return { timeZone: zone, complete, ...costsOf(found, budgets, await models.spent(scope)) };
    },
    async quality(scope, days) {
      const { now, zone } = await around(scope);
      const { complete } = await quality.refresh(scope, { now, zone, pages: LOOK_PAGES });
      const found = await quality.days(scope, dayBefore(dayAt(now, zone), days - 1));
      return { timeZone: zone, complete, total: shared(found.reduce<Counts>((sum, { figures }) => plus(sum, figures), NOTHING)), days: found.map(({ day, figures }) => ({ day, ...shared(figures) })).reverse() };
    },
    async tend(scope) {
      const { now, zone } = await around(scope);
      for (const fold of [usage, quality]) {
        await fold.refresh(scope, { now, zone, pages: ROUND_PAGES });
        await fold.tidy(scope, now, zone);
      }
    },
  };
}
export type { Costs } from './costs.js';
