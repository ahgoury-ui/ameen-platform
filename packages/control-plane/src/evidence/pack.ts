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

function readMe(tenantId: string, { name, note }: Framework, { from, to }: Period): Uint8Array {
  return new TextEncoder().encode(`Evidence of ${tenantId} for: ${name}
From ${from} to ${to}, days in UTC.

This is a collection of records and a table of what the platform does beside what the framework
asks for. It is designed to support compliance with it. It is no statement that a requirement is
met, no audit and no legal advice.
${note}

mapping.json        each clause: whose it is, what contributes to it, how far the clause was
                    confirmed ("mark"), and the gaps, listed once more by themselves
controls.json       what contributes, where in the source it is shown, and how many records of
                    the period show it at work
records/            the ledger of the period, record after record, with the digests of each
changes.json        changes that needed a second person: who asked, who decided, when
break-glass.json    emergencies in which the second person came afterwards
models.json         the models that answer or answered here, and what their examination found
consent.json        the texts people agree to, and how often they did in the period
data-requests.json  what people asked about their data, and whether it was answered in time
retention.json      how long each kind of data is kept
integrity.json      what the platform found when it checked its whole ledger for this pack
manifest.json       the list of all files with their digests; signature.json signs it

To check it: npm run verify:ledger -- <this file> --keys <public keys of the operator>
Take the keys from the operator, not from this file. That shows that no file was changed, removed
or added and that the records follow each other. The people who are served are masked, so the
digest of a record cannot be made again from what is here. Whoever may hold an export of the whole
ledger adds --against <export.jsonl>, and every record is held against it.
`);
}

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

async function* filesOf(deps: ControlPlaneDeps, { scope, framework, period }: Asked, span: Span): AsyncGenerator<TarFile> {
  const { trust, policy: { breakGlass } } = deps;
  const counts = new Map<string, number>();
  const file = (path: string, value: unknown): TarFile => ({ path, bytes: jsonBytes(forPack(value)) });
  yield { path: 'read-me.txt', bytes: readMe(scope.tenantId, framework, period) };
  yield* jsonLines('records', recordsOf(trust.ledger, scope, span, (type) => void counts.set(type, (counts.get(type) ?? 0) + 1)));
  const controls = deps.frameworks.controls.map((control) => ({ ...control, recordsInPeriod: control.ledger === 'platform' ? LEDGER_OF_PLATFORM : [...counts].reduce((sum, [type, count]) => (control.records.some((pattern) => isShownBy(pattern, type)) ? sum + count : sum), 0) }));
  // The table is written by us and names nobody: it goes as it is.
  yield { path: 'controls.json', bytes: jsonBytes(controls) };
  const pick = (which: (row: Framework['rows'][number]) => boolean): readonly string[] => framework.rows.filter(which).map(({ part, ref }) => (part === undefined ? ref : `${part}: ${ref}`));
  yield { path: 'mapping.json', bytes: jsonBytes({ ...framework, standing: standingOf(framework), gaps: pick(({ fit }) => fit.includes('not_met')), notConfirmedFromTheText: pick(({ mark }) => mark !== 'confirmed') }) };
  yield file('changes.json', await changesOf(deps, scope, period));
  yield file('break-glass.json', (await newestTo((cursor) => breakGlass.list(scope, { limit: 100, ...(cursor === undefined ? {} : { cursor }) }), period.since - CHANGE_MS)).filter(({ createdAt, reviewed }) => within(period, createdAt) || within(period, reviewed?.at)));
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
    const about = { id, framework: framework.id, from, to, ledger: ledgerOfTenant(scope.tenantId), firstRecord: span.first, lastRecord: span.last, records: Math.max(0, span.last - span.first + 1) };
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
