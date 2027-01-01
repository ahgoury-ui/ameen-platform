/**
 * The end of a trial: who may begin it, what it does, and the rounds in which it goes on. First
 * the record says that it ends, and lets go of the address; then the tenant goes out of service,
 * rests, and is erased as every tenant is; then the receipt is written and the place is free. A
 * server that stops anywhere leaves something that the next round finds. See decision 0128.
 */
import { ErrorCodes, PlatformError, isTrialId, isoTimestamp, platformScope, type ActorRef, type JsonObject, type Tenant } from '@ameen/kernel';
import type { ControlPlaneDeps } from '../deps.js';
import type { TenantUsage } from '../metering/usage.js';
import { QUIET_MS, eraseTenant, isQuiet } from '../platform/kinds.js';
import type { BundleShelf } from '../platform/shelf.js';
import type { Tenants } from '../platform/tenants.js';
import { endLetter } from './letters.js';
import { byItself } from './make.js';
import { isConflict, type Book, type Ending, type TrialRecord } from './records.js';

export const TRIAL_ENDED = 'platform.trial.ended';
/** What nobody went on with for so long is cleaned up. */
export const GIVEN_UP_MS = 10 * 60_000;
/** A letter that a server took on and did not report is taken on again after so long. */
const LETTER_MS = 10 * 60_000;
const DAY_MS = 86_400_000;
const ITSELF: ActorRef = Object.freeze({ kind: 'system', id: 'sign-up' });

export interface EndDeps {
  readonly deps: ControlPlaneDeps;
  readonly book: Book;
  readonly tenants: Tenants;
  readonly shelf: BundleShelf;
  readonly usage: TenantUsage;
}
export interface Said {
  readonly why: Ending;
  readonly by: ActorRef;
  readonly said?: string;
}
export interface Ends {
  /** At once out of service, and erased by the rounds that follow. `not_found` when there is no such trial. */
  end(id: string, said: Said): Promise<void>;
  /** One round: what is over ends, what is left over is cleaned up, and who has to be told is told. */
  tend(stopped: () => boolean): Promise<void>;
}

/** The record says so before anything is done, and holds no address from then on. */
const ending = (said: Said) => ({ address: _address, warning: _warning, ...record }: TrialRecord): TrialRecord | undefined => (record.state === 'ending' ? undefined : { ...record, state: 'ending', ending: said });

/** As far as it can go now. */
async function goOn({ deps, book, tenants, shelf, usage }: EndDeps, id: string, { who, after, pack, madeAt, ending: said }: TrialRecord): Promise<void> {
  const { platform, clock, trust } = deps;
  const { tenantId } = deps.reservedScope(platformScope());
  if (who !== undefined) {
    await book.addresses.forget(who, id);
    await book.records.change(id, ({ who: _who, ...record }) => record);
  }
  const known = await platform.tenants.get(platformScope(), id as Tenant['id']);
  if (known) {
    const { tenant, version } = known;
    if (tenant.status !== 'suspended' && tenant.status !== 'deleted') return void (await platform.tenants.put(platformScope(), { ...tenant, status: 'suspended', updatedAt: isoTimestamp(clock) }, { ifVersion: version }));
    if (!isQuiet(deps, tenant)) return;
    await eraseTenant(deps, { tenants, shelf, usage }, known, byItself(tenantId, clock), { trial: true });
  }
  const subject = `tenant:${id}`;
  const data = { why: said?.why ?? 'unfinished', pack, madeAt, ...(said?.said === undefined ? {} : { reason: said.said }) } as JsonObject;
  await trust.ledger.appendOnce(platformScope(), { type: TRIAL_ENDED, actor: said?.by ?? ITSELF, subject, data, occurredAt: isoTimestamp(clock) }, { after, isSame: ({ body }) => body['type'] === TRIAL_ENDED && body['subject'] === subject });
  await book.records.remove(id);
  await book.places.free(id);
}

/** Once, and a second time only when a server stopped between the letter and the note of it. */
async function warn({ deps: { signUp, clock }, book }: EndDeps, id: string): Promise<void> {
  const now = clock.now();
  const claimed = await book.records.change(id, (record) => (record.state === 'open' && !record.warned && !(record.warning !== undefined && now - Date.parse(record.warning) < LETTER_MS) ? { ...record, warning: isoTimestamp(clock) } : undefined));
  if (!signUp || claimed?.address === undefined) return;
  await signUp.mail.send(platformScope(), endLetter(claimed.address, { id: `${id}-ends`, locale: claimed.locale, endsAt: claimed.endsAt, url: signUp.url() }));
  await book.records.change(id, (record) => (record.state === 'open' ? { ...record, warned: true } : undefined));
}

/** A trial that no record is about, as one that a stopped server wrote after it was given up: it gets one that ends it. */
async function strays({ deps: { platform, clock, trust }, book }: EndDeps, known: ReadonlySet<string>, stopped: () => boolean): Promise<void> {
  const before = clock.now() - GIVEN_UP_MS;
  for (let cursor: string | undefined; !stopped();) {
    const page = await platform.tenants.list(platformScope(), { limit: 100, ...(cursor === undefined ? {} : { cursor }) });
    for (const { id, packIds, defaultLocale, createdAt, trial } of page.items) {
      if (!isTrialId(id) || known.has(id) || Date.parse(createdAt) > before) continue;
      const after = (await trust.ledger.read(platformScope(), { limit: 1 })).bounds.last;
      await book.records.add(id, { state: 'ending', pack: packIds[0] ?? '', locale: defaultLocale, plan: { id: '', version: 0 }, madeAt: createdAt, touchedAt: createdAt, endsAt: trial?.endsAt ?? createdAt, after, ending: { why: 'unfinished', by: ITSELF } });
    }
    if (page.cursor === undefined) break;
    cursor = page.cursor;
  }
  for (const { who, id } of await book.addresses.olderThan(before)) if (!(await book.records.get(id))) await book.addresses.forget(who, id);
  for (const [id, at] of Object.entries((await book.places.read()).names)) if (Date.parse(at) < before && !(await book.records.get(id))) await book.places.free(id);
}

export function createEnds(all: EndDeps): Ends {
  const { deps, book } = all;
  const { clock, metering, signUp, onTrialTrouble } = deps;

  /** Not any more once its time is over: nobody is told that something will end which has. */
  const isNear = ({ endsAt }: TrialRecord, days: number): boolean => clock.now() >= Date.parse(endsAt) - days * DAY_MS && clock.now() < Date.parse(endsAt);

  async function one(id: string, record: TrialRecord, time: number): Promise<void> {
    const isOver = record.state === 'open' && time >= Date.parse(record.endsAt);
    const isLeft = record.state === 'making' && clock.now() - Date.parse(record.touchedAt) > GIVEN_UP_MS;
    // Looked at once more while it is written: somebody may have gone on with it just now.
    const begun = isOver || isLeft ? await book.records.change(id, (now) => (now.state === record.state && now.touchedAt === record.touchedAt ? ending({ why: isOver ? 'time' : 'unfinished', by: ITSELF })(now) : undefined)) : undefined;
    const last = begun ?? record;
    if (last.state === 'ending') return goOn(all, id, last);
    if (signUp && record.state === 'open' && !record.warned && isNear(record, signUp.settings.warnDays)) await warn(all, id);
  }
  return Object.freeze({
    async end(id, said) {
      const found = await book.records.get(id);
      if (!found) throw new PlatformError(ErrorCodes.NOT_FOUND, 'control plane: there is no such trial');
      const begun = await book.records.change(id, ending(said));
      // Trouble from here on is the business of the next round: that it ends is written.
      if (begun) await goOn(all, id, begun).catch((error: unknown) => isConflict(error) || onTrialTrouble('a trial that ends', error));
    },
    async tend(stopped) {
      // Erasing cannot be taken back: one clock that is wrong does not decide it, and neither does one that is behind.
      const time = Math.min(await metering.time.now(), clock.now());
      const found = await book.records.all();
      for (const { id, record } of found) {
        if (stopped()) return;
        await one(id, record, time).catch((error: unknown) => isConflict(error) || onTrialTrouble(record.state === 'open' ? 'the end of a trial, or the letter about it' : 'a trial that ends', error));
      }
      await strays(all, new Set(found.map(({ id }) => id)), stopped);
    },
  } satisfies Ends);
}

export { QUIET_MS };
