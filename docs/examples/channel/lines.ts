/** What the channel keeps, sealed like everything in the store: a record for each line while its conversation goes on, and the digits with which somebody signs in. */
import { ErrorCodes, PlatformError, createPersonIndex, cryptoRegistry, lineId, type AuthLevel, type DataSubjectSource, type JsonObject, type Principal, type TenantScope } from '@ameen/kernel';
import type { Modules } from '@ameen/server';
import { NOTES, type Choice } from './channel.ts';

const LINES = 'notes.lines';
const DIGITS = 'notes.digits';
const LINKED = 'notes.linked';
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const KEPT = 48 * HOUR;
const PREFIX = lineId(NOTES, '');

export interface SignedIn {
  readonly customerId: string;
  readonly level: AuthLevel;
  readonly labels?: readonly string[];
  readonly since: string;
  readonly until: number;
}
export interface Line {
  readonly sessionId: string;
  /** What the numbers under the last answer stand for, and since when. */
  readonly choices?: { readonly at: number; readonly list: readonly Choice[] };
  /** The consent that was asked for. */
  readonly asked?: { readonly purpose: string; readonly version: string; readonly locale: string };
  /** They were told how to sign in: eight digits are a try. */
  readonly signing?: true;
  readonly signedIn?: SignedIn;
  /** The last note and its answer, in case the provider did not get it. */
  readonly last?: { readonly id: string; readonly text: string };
}
export interface Kept {
  readonly line: Line;
  readonly version: number;
}
interface Digits {
  readonly who: SignedIn;
  /** The note that brought them. Looked at again, it is still that. */
  readonly usedBy?: string;
}

const json = (value: object): JsonObject => JSON.parse(JSON.stringify(value)) as JsonObject;
const newLine = (): Line => ({ sessionId: `s_${cryptoRegistry.randomToken(32)}` });

export function createLines({ store, trust, clock }: Pick<Modules, 'store' | 'trust' | 'clock'>) {
  const { kv } = store.storage;
  const linked = createPersonIndex(kv, cryptoRegistry, LINKED);
  const keyOf = (line: string): string => line.slice(PREFIX.length);
  /** A digest under the tenant's own key: without it nobody can try numbers until one fits. */
  async function digest(scope: TenantScope, text: string): Promise<string> {
    if (!store.keys) throw new PlatformError(ErrorCodes.UNAVAILABLE, 'notes: this store keeps no keys');
    return (await store.keys.digest(scope, NOTES, text)).replace(/^[^:]*:/, '');
  }
  const write = (scope: TenantScope, line: string, next: Line, ifVersion: number): Promise<number> => kv.set(scope, LINES, keyOf(line), json(next), { ifVersion, ttlMs: KEPT });

  return {
    idOf: async (scope: TenantScope, from: string): Promise<string> => lineId(NOTES, await digest(scope, `from\n${from}`)),

    /** The record of a line. A new one is written at once, so that the same note, sent again, meets the same conversation. */
    async open(scope: TenantScope, line: string): Promise<Kept> {
      const found = await kv.get<JsonObject>(scope, LINES, keyOf(line));
      const kept = found?.value as unknown as Line | undefined;
      // What somebody who was signed in saw and began is not for whoever holds the telephone afterwards.
      if (found && kept && (!kept.signedIn || kept.signedIn.until > clock.now())) return { line: kept, version: found.version };
      const fresh = newLine();
      return { line: fresh, version: await write(scope, line, fresh, found?.version ?? 0) };
    },

    /** Writes over what was read, and over nothing else. Whoever signs in is noted first, so that an erasure finds the line. */
    async save(scope: TenantScope, line: string, next: Line, version: number): Promise<void> {
      const { signedIn } = next;
      if (!signedIn) return void (await write(scope, line, next, version));
      const stamp = await trust.erasures.stamp(scope, signedIn.customerId);
      await linked.add(scope, signedIn.customerId, `line.${keyOf(line)}`, { ttlMs: KEPT + HOUR });
      await write(scope, line, next, version);
      await trust.erasures.holds(scope, signedIn.customerId, stamp).catch(async (error: unknown) => {
        await kv.delete(scope, LINES, keyOf(line));
        throw error;
      });
    },

    /** Eight digits for somebody who is signed in on the site. They hold for ten minutes, and for one line. */
    async offer(scope: TenantScope, { id, authLevel, accessLabels, authenticatedAt, expiresAt }: Principal): Promise<string> {
      const stamp = await trust.erasures.stamp(scope, id);
      // Never worth a fresh proof of who it is: digits can be told to somebody.
      const level = authLevel === 'step_up' ? 'authenticated' : authLevel;
      const ends = Date.parse(expiresAt ?? '');
      const until = Math.min(clock.now() + HOUR, Number.isNaN(ends) ? Infinity : ends);
      const digits = Array.from({ length: 8 }, () => String(cryptoRegistry.randomBytes(4).reduce((sum, byte) => (sum * 256 + byte) % 10, 0))).join('');
      const key = await digest(scope, `digits\n${digits}`);
      await linked.add(scope, id, `digits.${key}`, { ttlMs: HOUR });
      await kv.set(scope, DIGITS, key, json({ who: { customerId: id, level, ...(accessLabels ? { labels: accessLabels } : {}), since: authenticatedAt, until } } satisfies Digits), { ifVersion: 0, ttlMs: 10 * MINUTE });
      await trust.erasures.holds(scope, id, stamp).catch(async (error: unknown) => {
        await kv.delete(scope, DIGITS, key);
        throw error;
      });
      return digits;
    },

    /** Who the digits are for. Of two notes with the same digits one signs in. */
    async redeem(scope: TenantScope, digits: string, note: string): Promise<SignedIn | undefined> {
      const key = await digest(scope, `digits\n${digits}`);
      const found = await kv.get<JsonObject>(scope, DIGITS, key);
      const kept = found?.value as unknown as Digits | undefined;
      if (!found || !kept || kept.who.until <= clock.now() || (kept.usedBy !== undefined && kept.usedBy !== note)) return undefined;
      await kv.set(scope, DIGITS, key, { ...found.value, usedBy: note }, { ifVersion: found.version, ttlMs: 10 * MINUTE });
      return kept.who;
    },

    /** Counts, and says how many there were in this stretch of time. */
    count: async (scope: TenantScope, what: string, forMs: number): Promise<number> => kv.increment(scope, 'notes.counts', `${cryptoRegistry.hash('sha-256', what).value}.${String(Math.floor(clock.now() / forMs))}`, 1, { ttlMs: 2 * forMs }),
    newLine,

    /** What a request about personal data reaches here: by the id of a customer, or by that of a line. */
    source: {
      name: NOTES,
      async collect(scope: TenantScope, subjectId: string) {
        const names = subjectId.startsWith(PREFIX) ? [`line.${keyOf(subjectId)}`] : await linked.names(scope, subjectId);
        const found: JsonObject[] = [];
        for (const name of names.filter((one) => one.startsWith('line.'))) {
          const line = (await kv.get<JsonObject>(scope, LINES, name.slice(5)))?.value as unknown as Line | undefined;
          if (line && (subjectId.startsWith(PREFIX) || line.signedIn?.customerId === subjectId)) found.push({ line: `${PREFIX}${name.slice(5)}`, ...(line.signedIn ? { signedInUntil: new Date(line.signedIn.until).toISOString() } : {}), ...(line.last ? { lastAnswer: line.last.text } : {}) });
        }
        return found;
      },
      async erase(scope: TenantScope, subjectId: string) {
        if (subjectId.startsWith(PREFIX)) return (await kv.delete(scope, LINES, keyOf(subjectId))) ? 1 : 0;
        let gone = 0;
        for (const name of await linked.names(scope, subjectId)) {
          const [kind = '', key = ''] = name.split(/\.(.*)/s);
          if (await kv.delete(scope, kind === 'line' ? LINES : DIGITS, key)) gone += 1;
          await linked.remove(scope, subjectId, name);
        }
        return gone;
      },
    } satisfies DataSubjectSource,
  };
}
