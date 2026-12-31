/**
 * The queues in which people answer the customers of a tenant. As long as none is named, no case is
 * kept, and nothing of a conversation beyond what a session holds. Because the first queue begins
 * the keeping of what customers write, the settings take effect by a change that a second person
 * approves; who may ask and who approves is decided there. Decisions 0061 and 0123.
 */
import { ErrorCodes, PlatformError, canonicalJson, tryCurrentTenantContext, type ActorRef, type AuditLedgerPort, type JsonObject, type KeyValueStore, type LocalizedText, type TenantScope } from '@ameen/kernel';
import type { CaseTimes } from './types.js';

export const HANDOFF = 'runtime.handoff';
const KEY = 'settings';
const HOUR = 3_600_000;
const MINUTE = 60_000;

export const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
export type Weekday = (typeof WEEKDAYS)[number];

export interface Queue {
  readonly name: string;
  readonly title: LocalizedText;
  /** From when to when somebody is there, by weekday, in the time zone of the tenant. A day that is not named has nobody. Without any, nothing is said of it. */
  readonly hours?: Readonly<Partial<Record<Weekday, readonly (readonly [from: string, to: string])[]>>>;
}

export interface HandoffSettings {
  readonly queues: readonly Queue[];
  /** The queue for whatever names none, or one that is not here. */
  readonly standard: string;
  /** How long a case waits until it ends with nobody. */
  readonly waitHours: number;
  /** How long a person who has a case may leave the customer without an answer. */
  readonly answerMinutes: number;
}

/** What naming queues brings with it, in plain words. It is part of the change, so whoever approves has it before them, and the ledger has its digest. */
export const KEEPS: LocalizedText = Object.freeze({
  en: 'From now on the text of conversations is kept when a person is needed: what the customer wrote, what the assistant answered and what your staff write. It is kept while the case is open, for 30 days at most, and up to 90 days after it has ended; for somebody who has not signed in, 24 hours after. The messages of the last 24 hours of each conversation are kept too, so that they can go into a case.',
  ar: 'من الآن فصاعداً يُحفظ نص المحادثات عندما تكون هناك حاجة إلى شخص: ما كتبه العميل وما أجاب به المساعد وما يكتبه موظفوكم. ويُحفظ ما دامت الحالة مفتوحة، لمدة 30 يوماً على الأكثر، وحتى 90 يوماً بعد انتهائها؛ ولمن لم يسجل الدخول 24 ساعة بعد انتهائها. كما تُحفظ رسائل آخر 24 ساعة من كل محادثة حتى يمكن إضافتها إلى الحالة.',
});

const invalid = (reason: string): PlatformError => new PlatformError(ErrorCodes.VALIDATION_FAILED, `runtime: ${reason}`, { details: { reason } });
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const whole = (value: unknown, least: number, most: number): value is number => Number.isInteger(value) && (value as number) >= least && (value as number) <= most;
const NAME = /^[a-z][a-z0-9-]{0,63}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$|^24:00$/;

function titleOf(value: unknown, locales: readonly string[]): LocalizedText {
  if (!isObject(value) || Object.keys(value).length === 0 || Object.keys(value).length > 10) throw invalid('title_invalid');
  for (const [language, text] of Object.entries(value)) if (!/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/.test(language) || typeof text !== 'string' || text.trim() === '' || text.length > 80 || /[\p{Cc}\p{Cf}]/u.test(text)) throw invalid('title_invalid');
  // A customer reads it in the language they write in.
  if (locales.some((locale) => value[locale] === undefined && value[locale.split('-')[0] ?? ''] === undefined)) throw invalid('title_language_missing');
  return value as LocalizedText;
}

function hoursOf(value: unknown): NonNullable<Queue['hours']> {
  if (!isObject(value) || Object.keys(value).length === 0) throw invalid('hours_invalid');
  for (const [day, spans] of Object.entries(value)) {
    if (!(WEEKDAYS as readonly string[]).includes(day) || !Array.isArray(spans) || spans.length === 0 || spans.length > 4) throw invalid('hours_invalid');
    let before = '';
    for (const span of spans as unknown[]) {
      const [from, to, ...more] = Array.isArray(span) ? (span as unknown[]) : [];
      if (typeof from !== 'string' || typeof to !== 'string' || more.length > 0 || !TIME.test(from) || !TIME.test(to) || from >= to || from < before) throw invalid('hours_invalid');
      before = to;
    }
  }
  return value as NonNullable<Queue['hours']>;
}

/** The settings as given, when they are usable. `null` stands for no queues at all. */
export function checkHandoff(given: unknown, locales: readonly string[]): HandoffSettings | null {
  if (given === null) return null;
  if (!isObject(given) || Object.keys(given).some((key) => !['queues', 'standard', 'waitHours', 'answerMinutes'].includes(key))) throw invalid('settings_invalid');
  const { queues, standard, waitHours = 72, answerMinutes = 15 } = given;
  if (!Array.isArray(queues) || queues.length === 0 || queues.length > 20) throw invalid('queues_invalid');
  const read = queues.map((queue): Queue => {
    if (!isObject(queue) || Object.keys(queue).some((key) => !['name', 'title', 'hours'].includes(key)) || typeof queue['name'] !== 'string' || !NAME.test(queue['name'])) throw invalid('queue_invalid');
    return { name: queue['name'], title: titleOf(queue['title'], locales), ...(queue['hours'] === undefined ? {} : { hours: hoursOf(queue['hours']) }) };
  });
  if (new Set(read.map(({ name }) => name)).size !== read.length) throw invalid('queue_twice');
  if (!read.some(({ name }) => name === standard)) throw invalid('standard_unknown');
  if (!whole(waitHours, 1, 14 * 24)) throw invalid('wait_invalid');
  if (!whole(answerMinutes, 5, 8 * 60)) throw invalid('answer_invalid');
  return { queues: read, standard: standard as string, waitHours, answerMinutes };
}

export interface Handoff {
  /** The settings as given, when they are usable for the tenant whose flow is running. Rejects otherwise. */
  check(scope: TenantScope, given: unknown): HandoffSettings | null;
  /** The queues as they are now, with the version a change of them names. */
  get(scope: TenantScope): Promise<{ readonly settings: HandoffSettings | null; readonly version: number }>;
  /** Puts settings in force over the version that was seen. Called when a change was approved, and by nobody else. */
  set(scope: TenantScope, settings: HandoffSettings | null, change: { readonly actor: ActorRef; readonly changeId: string; readonly replaces: number }): Promise<void>;
}

export function createHandoff({ kv, ledger, now }: { readonly kv: KeyValueStore; readonly ledger: Pick<AuditLedgerPort, 'append'>; readonly now: () => number }): Handoff {
  const read = async (scope: TenantScope): Promise<{ readonly settings: HandoffSettings | null; readonly version: number }> => {
    const entry = await kv.get<JsonObject>(scope, HANDOFF, KEY);
    return { settings: (entry?.value['settings'] ?? null) as HandoffSettings | null, version: entry?.version ?? 0 };
  };
  return Object.freeze({
    check(scope, given) {
      const tenant = tryCurrentTenantContext()?.tenant;
      // Which languages a title needs is the tenant's to say.
      if (tenant?.id !== scope.tenantId) throw new PlatformError(ErrorCodes.TENANT_MISSING, 'runtime: the queues are of no tenant');
      return checkHandoff(given, tenant.locales);
    },
    get: read,
    async set(scope, settings, { actor, changeId, replaces }) {
      const { version, settings: current } = await read(scope);
      if (version !== replaces) throw new PlatformError(ErrorCodes.CONFLICT, 'runtime: the queues were changed meanwhile');
      const names = (one: HandoffSettings | null): string[] => (one?.queues ?? []).map(({ name }) => name);
      await ledger.append(scope, {
        type: 'runtime.handoff.set', actor, subject: 'runtime:handoff', occurredAt: new Date(now()).toISOString(),
        data: { change: changeId, queues: names(settings), before: names(current), same: canonicalJson(settings as unknown as JsonObject | null) === canonicalJson(current as unknown as JsonObject | null), ...(settings === null ? {} : { standard: settings.standard, waitHours: settings.waitHours, answerMinutes: settings.answerMinutes }) },
      });
      await kv.set(scope, HANDOFF, KEY, { settings: settings as unknown as JsonObject | null }, { ifVersion: replaces });
    },
  } satisfies Handoff);
}

export const timesOf = ({ waitHours, answerMinutes }: HandoffSettings): CaseTimes => ({ waitMs: waitHours * HOUR, answerMs: answerMinutes * MINUTE });

/** The queue of a name. A name nobody serves goes to the standard one: no request for a person is lost over a name. */
export function queueOf({ queues, standard }: HandoffSettings, asked: string | undefined): { readonly queue: Queue; readonly asked?: string } {
  const found = queues.find(({ name }) => name === asked);
  if (found) return { queue: found };
  return { queue: queues.find(({ name }) => name === standard) as Queue, ...(asked === undefined ? {} : { asked }) };
}

/** Whether somebody is there by the hours that are set, and if not, when that changes: the next beginning within a week. Nothing for a queue without hours, or when the zone is not known. */
export function presenceOf({ hours }: Queue, now: number, zone: string | undefined): { readonly there: boolean; readonly next?: { readonly day: Weekday; readonly time: string; readonly inDays: number } } | undefined {
  if (hours === undefined || zone === undefined) return undefined;
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: zone, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now).map(({ type, value }) => [type, value]));
  const today = WEEKDAYS.indexOf(String(parts['weekday']).toLowerCase() as Weekday);
  const time = `${parts['hour']}:${parts['minute']}`;
  const spansOf = (offset: number) => hours[WEEKDAYS[(today + offset) % 7] as Weekday] ?? [];
  if (spansOf(0).some(([from, to]) => from <= time && time < to)) return { there: true };
  for (let inDays = 0; inDays <= 7; inDays += 1) {
    const span = spansOf(inDays).find(([from]) => inDays > 0 || from > time);
    if (span) return { there: false, next: { day: WEEKDAYS[(today + inDays) % 7] as Weekday, time: span[0], inDays } };
  }
  return { there: false };
}
