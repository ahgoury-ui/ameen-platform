/**
 * The evidence of a tenant for one framework and one period: what its ledger holds of it, who
 * decided on changes, which models answered, how consent and requests of people stand, whether the
 * ledger verifies, and the table that says which of it belongs to which clause, with its gaps.
 * What an auditor needs is in it, and nobody the tenant serves. See docs/guides/evidence.md.
 */
import { createIdGenerator, type JsonObject, type Principal, type TenantScope } from '@ameen/kernel';
import { ledgerOfTenant, jsonBytes, jsonLines, type TarFile } from '@ameen/trust';
import { actorOf, allOf, type ControlPlaneDeps } from '../deps.js';
import { invalid } from '../input.js';
import { tenantModels } from '../model-evidence.js';
import { isShownBy, standingOf, type Framework } from './frameworks.js';
import type { Leaving } from './leaving.js';
import { beganOf, readMe } from './read-me.js';
import { forPack, recordsOf, spanOf, type Span } from './records.js';

export const PACKS = 'evidence.packs';
const ENTRIES = { started: 'evidence.pack.started', created: 'evidence.pack.created', broken_off: 'evidence.pack.broken_off' } as const;
const DAY_MS = 86_400_000;
/** A year and what is needed to end it: longer periods are asked for in parts. */
export const MOST_DAYS = 400;
/** A change waits up to two weeks between being asked for and taking effect. */
const CHANGE_MS = 30 * DAY_MS;

export interface Period {
  /** First and last day, in UTC. */
  readonly from: string;
  readonly to: string;
  readonly since: number;
  /** The moment after the last day, or now. */
  readonly until: number;
}

export function periodOf(from: string, to: string, now: number): Period {
  const [since, last] = [from, to].map((day) => (/^\d{4}-\d{2}-\d{2}$/.test(day) ? Date.parse(`${day}T00:00:00.000Z`) : Number.NaN)) as [number, number];
  if ([[since, from], [last, to]].some(([at, day]) => Number.isNaN(at) || new Date(at as number).toISOString().slice(0, 10) !== day)) throw invalid('from and to are days, such as 2026-01-31');
  if (last < since || since > now) throw invalid('the period begins after it ends, or has not begun');
  if (last - since >= MOST_DAYS * DAY_MS) throw invalid(`a period has at most ${MOST_DAYS} days`);
  return { from, to, since, until: Math.min(last + DAY_MS, now + 1) };
}

const within = ({ since, until }: Period, at: string | undefined): boolean => at !== undefined && Date.parse(at) >= since && Date.parse(at) < until;

/** Everything of a list that is sorted from the newest, down to a moment. */
async function newestTo<T extends { readonly createdAt: string }>(page: (cursor: string | undefined) => Promise<{ readonly items: readonly T[]; readonly cursor?: string }>, oldest: number): Promise<readonly T[]> {
  const items: T[] = [];
  for (let cursor: string | undefined, more = true; more; ) {
    const next = await page(cursor);
    items.push(...next.items.filter(({ createdAt }) => Date.parse(createdAt) >= oldest));
    cursor = next.cursor;
    more = cursor !== undefined && next.items.every(({ createdAt }) => Date.parse(createdAt) >= oldest);
  }
  return items;
}

/** Who asked for a change, who decided, and when. What it held is named by its digest, which the ledger has as well. */
async function changesOf({ policy: { approvals } }: ControlPlaneDeps, scope: TenantScope, period: Period): Promise<readonly object[]> {
  const found = await newestTo((cursor) => approvals.list(scope, { limit: 100, ...(cursor === undefined ? {} : { cursor }) }), period.since - CHANGE_MS);
  return found.filter(({ createdAt, decision, appliedAt }) => [createdAt, decision?.at, appliedAt].some((at) => within(period, at)))
    .map(({ id, kind, subject, payloadDigest, reason, maker, status, createdAt, decision, appliedAt, appliedBy, failure }) => ({ id, kind, subject, payloadDigest, reason, maker, status, createdAt, decision, appliedAt, appliedBy, failure }));
}

/** The emergencies that were open to a review in the period, however long before it they began: one that nobody has looked at is what an auditor asks for first. */
async function emergenciesOf({ policy: { breakGlass } }: ControlPlaneDeps, scope: TenantScope, { since, until }: Period): Promise<readonly object[]> {
  const all = await allOf((cursor) => breakGlass.list(scope, { limit: 100, ...(cursor === undefined ? {} : { cursor }) }), Number.MAX_SAFE_INTEGER);
  return all.filter(({ createdAt, review, reviewed }) => Date.parse(createdAt) < until && (Date.parse(createdAt) >= since || review === 'due' || (reviewed !== undefined && Date.parse(reviewed.at) >= since)));
}

/** What people asked about their data: what kind, when and how it ended. Not who asked, nor what staff noted. */
async function requestsOf({ trust: { requests } }: ControlPlaneDeps, scope: TenantScope, period: Period): Promise<object> {
  const all = await allOf((cursor) => requests.list(scope, { limit: 100, ...(cursor === undefined ? {} : { cursor }) }), Number.MAX_SAFE_INTEGER);
  const items = all.filter(({ receivedAt, closedAt }) => Date.parse(receivedAt) < period.until && (closedAt === undefined || Date.parse(closedAt) >= period.since))
    .map(({ id, type, status, receivedAt, dueAt, closedAt, overdueSince }) => ({ id, type, status, receivedAt, dueAt, closedAt, overdueSince }));
  return { received: items.filter(({ receivedAt }) => within(period, receivedAt)).length, open: items.filter(({ closedAt }) => closedAt === undefined).length, late: items.filter(({ overdueSince }) => overdueSince !== undefined).length, items };
}

async function consentOf({ trust: { consent } }: ControlPlaneDeps, scope: TenantScope, counts: ReadonlyMap<string, number>): Promise<object> {
  const versions = await allOf((cursor) => consent.versions(scope, { limit: 100, ...(cursor === undefined ? {} : { cursor }) }));
  return {
    recordsInPeriod: Object.fromEntries([...counts].filter(([type]) => type.startsWith('consent.'))),
    texts: versions.map(({ purpose, version, textHash, status, createdBy, createdAt, activatedAt, retiredAt }) => ({ purpose, version, textHash, status, createdBy, createdAt, activatedAt, retiredAt })),
  };
}

const LEDGER_OF_PLATFORM = "on the platform's own ledger, which is shown to nobody but the operator's auditor";

interface Asked {
  readonly scope: TenantScope;
  readonly by: Principal;
  readonly framework: Framework;
  readonly period: Period;
}

export interface EvidencePacks {
  /** The parcel, a piece at a time. The end of it is given out only once it is on record. */
  make(asked: Asked): { readonly name: string; readonly body: AsyncIterable<Uint8Array> };
  list(scope: TenantScope, page: { readonly limit: number; readonly cursor?: string }): Promise<{ readonly items: readonly object[]; readonly cursor?: string }>;
}

/** What the controls of a clause do not do, beside the clause: whoever reads the table alone must not take it for more than it is. */
const limitsOf = ({ frameworks }: ControlPlaneDeps, ids: readonly string[]): Readonly<Record<string, string>> => Object.fromEntries(frameworks.controls.flatMap(({ id, limits }) => (limits !== undefined && ids.includes(id) ? [[id, limits]] : [])));

async function* filesOf(deps: ControlPlaneDeps, { scope, framework, period }: Asked, span: Span): AsyncGenerator<TarFile> {
  const { trust } = deps;
  const counts = new Map<string, number>();
  const file = (path: string, value: unknown): TarFile => ({ path, bytes: jsonBytes(forPack(value)) });
  yield { path: 'read-me.txt', bytes: readMe(scope.tenantId, framework, period, span) };
  yield* jsonLines('records', recordsOf(trust.ledger, scope, span, (type) => void counts.set(type, (counts.get(type) ?? 0) + 1), async () => (await trust.ledger.verify(scope)).ok));
  const controls = deps.frameworks.controls.map((control) => ({ ...control, recordsInPeriod: control.ledger === 'platform' ? LEDGER_OF_PLATFORM : [...counts].reduce((sum, [type, count]) => (control.records.some((pattern) => isShownBy(pattern, type)) ? sum + count : sum), 0) }));
  // The table is written by us and names nobody: it goes as it is.
  yield { path: 'controls.json', bytes: jsonBytes(controls) };
  const pick = (which: (row: Framework['rows'][number]) => boolean): readonly string[] => framework.rows.filter(which).map(({ part, ref }) => (part === undefined ? ref : `${part}: ${ref}`));
  yield { path: 'mapping.json', bytes: jsonBytes({ ...framework, rows: framework.rows.map((row) => ({ ...row, limits: limitsOf(deps, row.controls) })), standing: standingOf(framework), gaps: pick(({ fit }) => fit.includes('not_met')), notConfirmedFromTheText: pick(({ mark }) => mark !== 'confirmed') }) };
  yield file('changes.json', await changesOf(deps, scope, period));
  yield file('break-glass.json', await emergenciesOf(deps, scope, period));
  yield { path: 'models.json', bytes: jsonBytes(await tenantModels(deps)) };
  yield file('consent.json', await consentOf(deps, scope, counts));
  yield file('data-requests.json', await requestsOf(deps, scope, period));
  yield file('retention.json', (await trust.retention.getSchedule(scope)) ?? null);
  yield { path: 'integrity.json', bytes: jsonBytes(await trust.ledger.verify(scope)) };
}

export function createEvidencePacks(deps: ControlPlaneDeps, leave: (parcel: Leaving) => AsyncGenerator<Uint8Array>): EvidencePacks {
  const { trust, clock, storage: { documents } } = deps;
  const ids = createIdGenerator({ clock });

  /** The list of packs has each from its start, so that one without an end is seen there. */
  function keeping({ scope, by }: Asked, id: string): NonNullable<Leaving['keep']> {
    let version = 0;
    let kept: JsonObject = {};
    return async (state, at, data) => {
      kept = { ...kept, ...data, state, ...(state === 'started' ? { startedAt: at, madeBy: actorOf(by) as unknown as JsonObject } : {}), ...(state === 'created' ? { madeAt: at } : {}) };
      ({ version } = await documents.put(scope, PACKS, id, kept, { ifVersion: version }));
    };
  }

  async function* parcel(asked: Asked, id: string): AsyncGenerator<Uint8Array> {
    const { scope, by, framework, period: { since, until, from, to } } = asked;
    const span = await spanOf(trust.ledger, scope, since, until);
    const about = { id, framework: framework.id, from, to, ledger: ledgerOfTenant(scope.tenantId), firstRecord: span.first, lastRecord: span.last, records: Math.max(0, span.last - span.first + 1), ...beganOf(span) };
    yield* leave({ scope, by, kind: 'evidence', entries: ENTRIES, id, asked: { framework: framework.id, from, to }, about: () => about, files: () => filesOf(deps, asked, span), keep: keeping(asked, id) });
  }

  return Object.freeze({
    make: (asked) => ((id) => ({ name: `${asked.scope.tenantId}-${asked.framework.id}-${asked.period.from}-${asked.period.to}.tar`, body: parcel(asked, id) }))(ids.next('evp')),
    async list(scope, { limit, cursor }) {
      const page = await documents.query<JsonObject>(scope, PACKS, { orderBy: { field: 'startedAt', direction: 'desc' }, limit, ...(cursor === undefined ? {} : { cursor }) });
      return { items: page.items.map(({ value }) => value), ...(page.cursor === undefined ? {} : { cursor: page.cursor }) };
    },
  } satisfies EvidencePacks);
}
