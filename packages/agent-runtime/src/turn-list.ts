/**
 * The turns of a tenant, newest first, for whoever has to see how they were handled. A turn's
 * record is named by its id, and an id begins with the time it was made, so the newest are found
 * by asking for names that begin with a stretch of time, going back. Only how a turn was handled
 * is kept of it when it has ended: no text of the customer and no result.
 */
import { ErrorCodes, PlatformError, type EventLog, type Holdings, type JsonObject, type TenantScope, type TurnTrace } from '@ameen/kernel';
import { turnStream } from './journal.js';

export interface TurnSummary {
  readonly turnId: string;
  /** The name records have for the session. Absent while the turn runs, and for one that never began. */
  readonly sessionId?: string;
  readonly trace?: TurnTrace;
  readonly state: 'ended' | 'running' | 'abandoned';
}

export interface TurnListOptions {
  /** Only turns older than this one: the last of the page before. */
  readonly before?: string;
  /** Only turns of this session, by its id or by the name records have for it. */
  readonly sessionId?: string;
  /** Default 25, at most 100. */
  readonly limit?: number;
}

export interface TurnPage {
  readonly items: readonly TurnSummary[];
  /** Give it as `before` to look further back. Absent when there is nothing older. */
  readonly cursor?: string;
}

const DIGITS = '0123456789abcdefghjkmnpqrstvwxyz';
const TIME_CHARS = 10;
const ID_CHARS = 26;
/** Names that begin alike for 12 days: 2 to the power of 30 milliseconds. */
export const WINDOW_CHARS = 4;
const PAGE = 500;
/** How many records one call may look at. */
const MAX_LOOKED_AT = 500;
export const TURN_ID = /^turn_[0-9a-hjkmnp-tv-z]{20,40}$/;

export function timeText(ms: number): string {
  let rest = ms;
  let text = '';
  for (let index = 0; index < TIME_CHARS; index += 1) {
    text = (DIGITS[rest % 32] as string) + text;
    rest = Math.floor(rest / 32);
  }
  return text;
}

type Deps = { readonly events: Pick<EventLog, 'read' | 'bounds'>; readonly holdings: Holdings; readonly now: () => number };

/** Turn ids that begin with `prefix` and lie before `before`, newest first. A stretch with many is taken apart. */
async function* idsUnder({ holdings }: Deps, scope: TenantScope, prefix: string, before: string): AsyncGenerator<string> {
  if (`turn_${prefix}` > before) return;
  const page = await holdings.list(scope, 'events', { prefix: turnStream(`turn_${prefix}`), limit: PAGE });
  if (page.cursor === undefined || prefix.length >= ID_CHARS) {
    const ids = page.items.map((name) => name.slice(turnStream('').length)).filter((id) => TURN_ID.test(id) && id < before);
    yield* ids.sort().reverse();
    return;
  }
  for (const digit of [...DIGITS].reverse()) yield* idsUnder({ holdings } as Deps, scope, prefix + digit, before);
}

/** Nothing for a turn whose record was erased, or removed with the retention schedule. */
async function summaryOf({ events }: Deps, scope: TenantScope, turnId: string): Promise<TurnSummary | undefined> {
  const stream = turnStream(turnId);
  const { last } = await events.bounds(scope, stream);
  const [event] = last === 0 ? [] : await events.read(scope, stream, { afterSequence: last - 1, limit: 1 });
  if (last > 0 && !event) return undefined;
  if (event?.type === 'turn.abandoned') return { turnId, state: 'abandoned' };
  if (event?.type !== 'turn.completed') return { turnId, state: 'running' };
  const { sessionId, trace } = event.data as JsonObject;
  return { turnId, state: 'ended', ...(typeof sessionId === 'string' ? { sessionId } : {}), ...(trace ? { trace: trace as unknown as TurnTrace } : {}) };
}

export async function listTurns(deps: Deps, scope: TenantScope, options: Omit<TurnListOptions, 'sessionId'> & { readonly sessions?: readonly string[] } = {}): Promise<TurnPage> {
  const { before = 'turn_~', sessions, limit = 25 } = options;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100 || (options.before !== undefined && !TURN_ID.test(before))) throw new PlatformError(ErrorCodes.VALIDATION_FAILED, 'runtime: the page of turns is not usable');
  const items: TurnSummary[] = [];
  const first = await deps.holdings.list(scope, 'events', { prefix: turnStream('turn_'), limit: 1 });
  const oldest = first.items[0]?.slice(turnStream('turn_').length, turnStream('turn_').length + WINDOW_CHARS);
  if (oldest === undefined) return { items };
  const start = options.before === undefined ? timeText(deps.now()) : before.slice('turn_'.length);
  let lookedAt = 0;
  // Every stretch of time from the one asked for back to the oldest record there is.
  for (let window = valueOf(start.slice(0, WINDOW_CHARS)); window >= valueOf(oldest); window -= 1) {
    for await (const turnId of idsUnder(deps, scope, timeText(window).slice(-WINDOW_CHARS), before)) {
      const found = await summaryOf(deps, scope, turnId);
      lookedAt += 1;
      if (found && (sessions === undefined || (found.sessionId !== undefined && sessions.includes(found.sessionId)))) items.push(found);
      if (items.length >= limit || lookedAt >= MAX_LOOKED_AT) return { items, cursor: turnId };
    }
  }
  return { items };
}

export function valueOf(text: string): number {
  return [...text].reduce((sum, digit) => sum * 32 + DIGITS.indexOf(digit), 0);
}
