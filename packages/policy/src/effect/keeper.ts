/**
 * Where the facts of decisions are kept: a key-value group, by day and person. They are written
 * beside the request and nobody waits for them; a write that fails, or for which there is no room,
 * is missing afterwards and counted as missing. They go after 90 days, with an erasure, and with a
 * rule of the tenant's retention schedule. Decision 0121.
 */
import { type Clock, type CryptoRegistry, type DataSubjectSource, type DecidedRequest, type DecisionFactsPort, type ErasurePort, type JsonObject, type KeyValueStore, type KvEntry, type RetentionTarget, type TenantScope } from '@ameen/kernel';
import { factsToKeep, keptFacts, type KeptFacts, type NameOf } from './facts.js';

/** Key-value namespace: day, name of the person and id of the receipt, to the facts. */
export const FACTS_NAMESPACE = 'policy.facts';
const DAY = 86_400_000;
export const FACTS_DAYS = 90;
/** Writes under way on one node. What comes beyond them is dropped: a queue without an end would be paid for by the requests. */
const MOST_AT_ONCE = 500;
const PAGE = 1000;
/** Whoever is not known has no name. */
const NOBODY = '-';

export interface DecisionFactsDeps {
  readonly kv: Pick<KeyValueStore, 'set' | 'delete' | 'list'>;
  readonly clock: Clock;
  readonly crypto: Pick<CryptoRegistry, 'hash'>;
  readonly names: {
    /** How a person is named from now on. */
    readonly of: NameOf;
    /** Every name they may have been kept under. */
    readonly all: (scope: TenantScope, subjectId: string) => Promise<readonly string[]>;
  };
  readonly erasures?: Pick<ErasurePort, 'holds'>;
  /** Told of facts that were not kept. */
  readonly onLost?: (why: unknown) => void;
}

export interface DecisionFacts extends DecisionFactsPort {
  /** Waits for the writes under way. */
  settled(): Promise<void>;
  /** The facts of the days from one moment to another, by receipt; at most `most` of them, the newest days first. `wanted`: of these receipts only, so that no others are held. */
  read(scope: TenantScope, span: { readonly from: number; readonly to: number; readonly most: number; readonly wanted?: { has(receiptId: string): boolean }; readonly until?: () => boolean }): Promise<ReadonlyMap<string, KeptFacts>>;
  readonly source: DataSubjectSource;
  readonly target: RetentionTarget;
}

const dayOf = (ms: number): string => new Date(ms).toISOString().slice(0, 10).replaceAll('-', '');

/** The days a span touches, newest first. */
function daysOf(from: number, to: number): string[] {
  const days: string[] = [];
  for (let at = Math.floor(to / DAY); at >= Math.floor(from / DAY); at -= 1) days.push(dayOf(at * DAY));
  return days;
}

/** What a person is told of one decision. Digests say nothing to them. */
function shown(value: unknown): JsonObject | undefined {
  const facts = keptFacts(value);
  return facts && { at: facts.at, action: facts.action.id, channel: facts.channel.kind, session: facts.session, authLevel: facts.customer.authLevel, args: facts.args, notKept: [...facts.left] };
}

/** Every day something may still be kept for. A day more on each side, for clocks that differ. */
const allDays = (now: number): string[] => daysOf(now - (FACTS_DAYS + 1) * DAY, now + DAY);

function placeOf({ kv, clock, names }: DecisionFactsDeps) {
  async function* entries(scope: TenantScope, prefix: string): AsyncGenerator<KvEntry> {
    let cursor: string | undefined;
    do {
      const page = await kv.list(scope, FACTS_NAMESPACE, { prefix, limit: PAGE, ...(cursor === undefined ? {} : { cursor }) });
      yield* page.items;
      cursor = page.cursor;
    } while (cursor !== undefined);
  }
  async function* ofPerson(scope: TenantScope, subjectId: string): AsyncGenerator<KvEntry> {
    const known = await names.all(scope, subjectId);
    for (const day of allDays(clock.now())) for (const name of known) yield* entries(scope, `${day}.${name}.`);
  }
  return { entries, ofPerson };
}

async function write({ kv, crypto, names, erasures }: DecisionFactsDeps, scope: TenantScope, { receiptId, request, erasureStamp }: DecidedRequest): Promise<void> {
  const facts = await factsToKeep(scope, request, names.of, crypto);
  const key = `${dayOf(Date.parse(request.at))}.${facts.customer.id ?? NOBODY}.${receiptId}`;
  await kv.set(scope, FACTS_NAMESPACE, key, JSON.parse(JSON.stringify(facts)) as JsonObject, { ttlMs: FACTS_DAYS * DAY });
  const { id } = request.customer;
  if (id === undefined || erasureStamp === undefined || !erasures) return;
  try {
    await erasures.holds(scope, id, erasureStamp);
  } catch (error) {
    // An erasure may have looked before the write: it is taken back.
    await kv.delete(scope, FACTS_NAMESPACE, key);
    throw error;
  }
}

export function createDecisionFacts(deps: DecisionFactsDeps): DecisionFacts {
  const { kv, clock, onLost } = deps;
  const { entries, ofPerson } = placeOf(deps);
  const underWay = new Set<Promise<void>>();

  return Object.freeze({
    keep(scope, decided) {
      if (underWay.size >= MOST_AT_ONCE) return onLost?.('too_many_at_once');
      const work: Promise<void> = write(deps, scope, decided).catch((error: unknown) => onLost?.(error)).finally(() => underWay.delete(work));
      underWay.add(work);
    },
    async settled() {
      while (underWay.size > 0) await Promise.allSettled([...underWay]);
    },
    async read(scope, { from, to, most, wanted, until }) {
      const found = new Map<string, KeptFacts>();
      for (const day of daysOf(from, to)) for await (const { key, value } of entries(scope, `${day}.`)) {
        if (found.size >= most || until?.() === true) return found;
        const receipt = key.slice(key.lastIndexOf('.') + 1);
        const facts = wanted === undefined || wanted.has(receipt) ? keptFacts(value) : undefined;
        if (facts) found.set(receipt, facts);
      }
      return found;
    },
    source: {
      name: 'decision-facts',
      async collect(scope, subjectId) {
        const found: JsonObject[] = [];
        for await (const { value } of ofPerson(scope, subjectId)) found.push(...[shown(value)].filter((one) => one !== undefined));
        return found;
      },
      async erase(scope, subjectId) {
        let erased = 0;
        for await (const { key } of ofPerson(scope, subjectId)) if (await kv.delete(scope, FACTS_NAMESPACE, key)) erased += 1;
        return erased;
      },
    },
    target: {
      name: 'decision-facts',
      async purge(scope, before) {
        const end = Date.parse(before);
        let gone = 0;
        // The oldest first, so that one that is cut off has done the part that was due longest.
        for (const day of allDays(clock.now()).filter((one) => one <= dayOf(end)).reverse()) for await (const { key, value } of entries(scope, `${day}.`)) {
          const at = Date.parse(String((value as JsonObject | null)?.['at']));
          if ((day < dayOf(end) || !(at >= end)) && (await kv.delete(scope, FACTS_NAMESPACE, key))) gone += 1;
        }
        return gone;
      },
    },
  } satisfies DecisionFacts);
}
