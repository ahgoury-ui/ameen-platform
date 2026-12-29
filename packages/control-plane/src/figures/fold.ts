/**
 * Figures of a tenant by the day, added up from its own records. Records are read once, a page at
 * a time, and added to one document for each day, so that a view over months reads one document a
 * day and never the records, however many there are.
 *
 * Each document says up to which record it was counted, and each is changed only over the version
 * that was read. So a process that dies in the middle, and two that count at the same time, count
 * no record twice; and the place to go on from is moved only after every day of the page is kept,
 * so that none is left out.
 */
import { ErrorCodes, PlatformError, isPlatformError, type JsonObject, type StoragePort, type TenantScope } from '@ameen/kernel';
import { dayAt } from '@ameen/model-gateway';

export const FIGURES = 'control.figures';
/** Older days are removed, and records that are older are not counted. */
export const KEPT_DAYS = 400;
export const PAGE = 500;
const ATTEMPTS = 20;
const DAY_MS = 86_400_000;

export interface Counted {
  readonly sequence: number;
  readonly at: string;
}
/** What is counted, and how records are added to a day. */
export interface Source<R extends Counted, D extends JsonObject> {
  readonly kind: 'usage' | 'quality';
  /** Records after a sequence, in order. `next` is the last that was looked at, also when it is none that counts. */
  page(scope: TenantScope, after: number, limit: number): Promise<{ readonly records: readonly R[]; readonly next: number; readonly last: number }>;
  add(day: D | undefined, records: readonly R[]): D;
}
export interface Day<D extends JsonObject> {
  readonly day: string;
  readonly figures: D;
}
export interface Progress {
  /** Whether every record there was when this was looked at is in the figures. */
  readonly complete: boolean;
}
export interface Fold<D extends JsonObject> {
  /** Counts what is not counted yet, at most so many pages of it. */
  refresh(scope: TenantScope, options: { readonly now: number; readonly zone: string; readonly pages: number }): Promise<Progress>;
  /** The days from one on, oldest first. At most 100. */
  days(scope: TenantScope, from: string): Promise<readonly Day<D>[]>;
  /** Removes days nobody can ask for any more. Returns how many. */
  tidy(scope: TenantScope, now: number, zone: string): Promise<number>;
}

const isConflict = (error: unknown): boolean => isPlatformError(error) && error.code === ErrorCodes.CONFLICT;
export const dayBefore = (day: string, days: number): string => new Date(Date.parse(`${day}T00:00:00Z`) - days * DAY_MS).toISOString().slice(0, 10);

/** Adds records to one day, those that it does not hold yet. */
async function keep<R extends Counted, D extends JsonObject>(documents: StoragePort['documents'], source: Source<R, D>, scope: TenantScope, day: string, records: readonly R[]): Promise<void> {
  const { kind } = source;
  const id = `${kind}:${day}`;
  for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
    const found = await documents.get(scope, FIGURES, id);
    const through = Number(found?.value['through'] ?? 0);
    const fresh = records.filter(({ sequence }) => sequence > through);
    const last = fresh.at(-1);
    if (last === undefined) return;
    const figures = source.add(found?.value['figures'] as D | undefined, fresh);
    try {
      await documents.put(scope, FIGURES, id, { kind, day, through: last.sequence, figures }, { ifVersion: found?.version ?? 0 });
      return;
    } catch (error) {
      // Somebody else counted meanwhile: what they counted is left out of the next try.
      if (!isConflict(error)) throw error;
    }
  }
  throw new PlatformError(ErrorCodes.UNAVAILABLE, 'figures: a day is being changed all the time');
}

export function createFold<R extends Counted, D extends JsonObject>({ kv, documents }: Pick<StoragePort, 'kv' | 'documents'>, source: Source<R, D>): Fold<D> {
  const { kind } = source;

  async function step(scope: TenantScope, zone: string, oldest: string): Promise<Progress & { readonly went: boolean }> {
    const cursor = await kv.get<JsonObject>(scope, FIGURES, kind);
    const after = Number(cursor?.value['after'] ?? 0);
    const { records, next, last } = await source.page(scope, after, PAGE);
    // A ledger that lost its end is shorter than what was counted of it: then nobody can say that everything is counted.
    if (next <= after) return { complete: last >= after, went: false };
    const days = new Map<string, R[]>();
    for (const record of records) {
      const time = Date.parse(record.at);
      const day = Number.isNaN(time) ? '' : dayAt(time, zone);
      if (day < oldest) continue;
      const own = days.get(day);
      if (own) own.push(record);
      else days.set(day, [record]);
    }
    for (const [day, own] of days) await keep(documents, source, scope, day, own);
    try {
      await kv.set(scope, FIGURES, kind, { after: next }, { ifVersion: cursor?.version ?? 0 });
    } catch (error) {
      // Somebody else moved it on: the next step begins where they are.
      if (!isConflict(error)) throw error;
    }
    return { complete: next >= last, went: true };
  }

  return {
    async refresh(scope, { now, zone, pages }) {
      const oldest = dayBefore(dayAt(now, zone), KEPT_DAYS);
      for (let page = 0; page < pages; page += 1) {
        const { complete, went } = await step(scope, zone, oldest);
        if (complete || !went) return { complete };
      }
      return { complete: false };
    },
    async days(scope, from) {
      const { items } = await documents.query(scope, FIGURES, { where: { kind }, orderBy: { field: 'day', direction: 'desc' }, limit: 100 });
      return items.map(({ value }) => ({ day: String(value['day']), figures: value['figures'] as D })).filter(({ day }) => day >= from).reverse();
    },
    async tidy(scope, now, zone) {
      const oldest = dayBefore(dayAt(now, zone), KEPT_DAYS);
      const { items } = await documents.query(scope, FIGURES, { where: { kind }, orderBy: { field: 'day', direction: 'asc' }, limit: 50 });
      const over = items.filter(({ value }) => String(value['day']) < oldest);
      for (const { id } of over) await documents.delete(scope, FIGURES, id);
      return over.length;
    },
  };
}
