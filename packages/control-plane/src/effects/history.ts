/**
 * The requests of the past that policy decided, as the ledger has them, each with what is still
 * remembered of it. The ledger says that there was a request; the facts say what it was. So one
 * whose facts are gone is seen, and never left out in silence. Decision 0121.
 */
import type { JsonObject, ReceiptAction, TenantScope } from '@ameen/kernel';
import type { DecisionFacts, KeptFacts, PastRequest } from '@ameen/policy';
import type { LedgerRecord, Trust } from '@ameen/trust';

/** Records of the ledger that are read for one effect. */
export const MOST_RECORDS = 40_000;
/** Requests that are looked at in one effect. */
export const MOST_REQUESTS = 5000;
const PAGE = 1000;

/** Why less was looked at than was asked for: too many requests, too many records or too long, or records that are no longer there. */
export type Cut = 'requests' | 'records' | 'time' | 'purged';

export interface History {
  /** In the order of their decisions. Those before `from` are only there for the limits. */
  readonly requests: readonly PastRequest[];
  readonly from: number;
  /** From here on every decision is among them. */
  readonly completeSince: number;
  readonly cut?: Cut;
}

interface Found extends PastRequest {
  /** Whom the receipt names, for one whose facts are gone. */
  readonly person?: string;
}

const isRecord = (value: unknown): value is JsonObject => typeof value === 'object' && value !== null && !Array.isArray(value);

/** The request a record is about, if it is a decision on a request and not on the answer to a question. */
function requestOf({ kind, body }: LedgerRecord): Found | undefined {
  const { policy, action, continues, id, sessionId, actor } = body;
  if (kind !== 'receipt' || !isRecord(policy) || !isRecord(action) || continues !== undefined) return undefined;
  const at = Date.parse(String(policy['decidedAt']));
  if (typeof id !== 'string' || !Number.isFinite(at)) return undefined;
  const customer = [actor, (actor as JsonObject | undefined)?.['onBehalfOf']].find((one) => isRecord(one) && one['kind'] === 'customer') as JsonObject | undefined;
  return { id, at, action: action as unknown as ReceiptAction, ...(typeof sessionId === 'string' ? { session: sessionId } : {}), ...(typeof customer?.['id'] === 'string' ? { person: customer['id'] } : {}) };
}

interface Reach {
  /** Nothing before this moment is needed. */
  readonly since: number;
  /** True as soon as the time is over. */
  readonly over: () => boolean;
  /** The most records that are looked at. */
  readonly most?: number;
}
interface Walk {
  /** Called for each record, newest first; `false` ends it. */
  readonly each: (record: LedgerRecord) => boolean;
}

/** Goes back through the ledger. Says from when on it has seen everything, and why it did not go further. */
async function goBack({ ledger }: Pick<Trust, 'ledger'>, scope: TenantScope, { since, over, most = MOST_RECORDS }: Reach, { each }: Walk): Promise<{ readonly completeSince: number; readonly cut?: Cut }> {
  const { firstRetained, last } = (await ledger.read(scope, { limit: 1 })).bounds;
  let [end, oldest, gapSince] = [last, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY];
  const until = (moment: number, cut?: Cut): { readonly completeSince: number; readonly cut?: Cut } => ({ completeSince: Math.max(moment, gapSince), ...(cut === undefined ? {} : { cut }) });
  while (end >= firstRetained) {
    if (last - end >= most) return until(oldest, 'records');
    if (over()) return until(oldest, 'time');
    const after = Math.max(end - PAGE, firstRetained - 1);
    const { records } = await ledger.read(scope, { afterSequence: after, limit: end - after });
    let next = end;
    for (const record of [...records].reverse()) {
      // Records that were lost, and whose loss somebody accepted: what was in them nobody knows.
      if (record.sequence !== next) gapSince = Math.max(gapSince, oldest);
      next = record.sequence - 1;
      const at = Date.parse(record.recordedAt);
      if (at < since || !each(record)) return until(since);
      oldest = at;
    }
    if (next !== after) gapSince = Math.max(gapSince, oldest);
    end = after;
  }
  return firstRetained > 1 ? until(oldest, 'purged') : until(Number.NEGATIVE_INFINITY);
}

/** What was found of a history: some of it, none, or none as far as was looked and not to the end. */
export type Sight = 'some' | 'none' | 'not_seen';

/** Looks whether policy decided anything since a moment, and before another if one is named. */
export async function lookForHistory(deps: Pick<Trust, 'ledger'>, scope: TenantScope, reach: Reach, before = Number.POSITIVE_INFINITY): Promise<Sight> {
  let found = false;
  const { completeSince } = await goBack(deps, scope, reach, { each: (record) => !(found = (requestOf(record)?.at ?? before) < before) });
  return found ? 'some' : completeSince > reach.since ? 'not_seen' : 'none';
}

/** Whether there is a history. Where not all of it was seen, there may be one, and that counts as one. */
export const hasHistory = async (...asked: Parameters<typeof lookForHistory>): Promise<boolean> => (await lookForHistory(...asked)) !== 'none';

export interface HistoryDeps {
  readonly trust: Pick<Trust, 'ledger' | 'persons'>;
  readonly facts: Pick<DecisionFacts, 'read'>;
}

/** Every name a person has in what was kept: the one of now first, then those of before. */
export const namesOf = async ({ persons }: Pick<Trust, 'persons'>, scope: TenantScope, person: string): Promise<readonly string[]> => (await persons.known(scope, person)).digests.map(({ value }) => value);

/**
 * The request with what is remembered of it, its customer named as today. The receipt says who it
 * was. Whose memory carries a name nobody can tell the person of would be somebody else to a rule
 * and to a limit: such a memory is as good as none.
 */
function withFacts({ person: _person, ...request }: Found, facts: KeptFacts | undefined, [name, ...earlier]: readonly string[]): PastRequest {
  const own = facts?.customer.id;
  if (facts && (own === undefined || own === name)) return { ...request, facts };
  if (facts && name !== undefined && earlier.includes(own as string)) return { ...request, facts: { ...facts, customer: { ...facts.customer, id: name } } };
  return { ...request, ...(name === undefined ? {} : { customer: name }) };
}

/** The requests since `from`, with those of the time before that a limit still counts. */
export async function readHistory({ trust, facts }: HistoryDeps, scope: TenantScope, { from, before, to, over }: { readonly from: number; readonly before: number; readonly to: number; readonly over: () => boolean }): Promise<History> {
  const found = new Map<string, Found>();
  const { completeSince, cut } = await goBack(trust, scope, { since: from - before, over }, {
    each(record) {
      const request = requestOf(record);
      // A change whose outcome staff found out later has a second receipt for the same decision. The first is the one that counts.
      if (request) found.set(`${String(record.body['idempotencyKey'] ?? request.id)}\u0000${request.at}`, request);
      return true;
    },
  });
  const inOrder = [...found.values()].reverse().sort((one, other) => one.at - other.at);
  const oldest = inOrder[0]?.at ?? to;
  const kept = await facts.read(scope, { from: oldest, to, most: MOST_RECORDS, wanted: new Set(inOrder.map(({ id }) => id)), until: over });
  const names = new Map<string, Promise<readonly string[]>>();
  const named = (person: string): Promise<readonly string[]> => {
    const all = names.get(person) ?? namesOf(trust, scope, person);
    names.set(person, all);
    return all;
  };
  const requests = await Promise.all(inOrder.map(async (request) => withFacts(request, kept.get(request.id), request.person === undefined ? [] : await named(request.person))));
  // What lies in a time that was not read to its beginning is only good for the limits.
  const begins = Math.max(from, completeSince);
  const inTime = requests.filter(({ at }) => at >= begins);
  const first = inTime.length > MOST_REQUESTS ? (inTime[inTime.length - MOST_REQUESTS] as PastRequest).at : begins;
  const why = first > begins ? 'requests' : begins > from ? (cut ?? 'purged') : over() ? 'time' : undefined;
  return { requests, from: first, completeSince, ...(why === undefined ? {} : { cut: why }) };
}
