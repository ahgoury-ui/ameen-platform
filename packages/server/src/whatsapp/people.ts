/**
 * What is kept about a line while its conversation goes on: where answers go, the last question's
 * buttons, and who signed in there. One sealed record for each, gone 48 hours after the last
 * message. The number is in it and nowhere else; everything else names the line by a keyed digest.
 */
import type { Card, Sender } from '@ameen/channels';
import {
  ErrorCodes, LINE_PREFIX, PlatformError, createPersonIndex, isPlatformError, lineId, personKey, type AuthLevel, type CryptoRegistry, type JsonObject, type KeyValueStore, type TenantKeysPort, type TenantScope, type TurnInput,
} from '@ameen/kernel';

export const PEOPLE = 'server.whatsapp.people';
export const NUMBERS = 'server.whatsapp.numbers';
export const LINKED = 'server.whatsapp.linked';
export const SIGNINS = 'server.whatsapp.signins';
const HOUR = 3_600_000;
const KEPT_MS = 48 * HOUR;
/** Longer than any record can name a customer: what is over is taken out whenever the record is written, and the last that is written with it goes 48 hours later. */
const LINKED_MS = KEPT_MS + 2 * HOUR;
const NUMBER_MS = 400 * 24 * HOUR;
const LINE = `${LINE_PREFIX}whatsapp:`;

/** A press that the channel answers itself, beside those that are turns. */
export type Pressed = TurnInput | { readonly kind: 'consent'; readonly purpose: string; readonly version: string; readonly locale: string; readonly granted: boolean };
export interface KeptCard extends Omit<Card, 'inputs'> {
  readonly inputs: readonly Pressed[];
  /** What was asked with them. It is asked again when nobody knows whether it arrived. */
  readonly text?: string;
}
/** Somebody signed in, on this line, until then. */
export interface SignedIn {
  readonly customerId: string;
  readonly level: AuthLevel;
  readonly labels?: readonly string[];
  readonly name?: string;
  readonly since: string;
  readonly until: number;
  /** The message with the digits. Looked at again, it is still that. */
  readonly by?: string;
  /** The conversation that begins when this is over: what was shown to somebody signed in is not gone on with by whoever holds the telephone then. */
  readonly next: string;
}
export interface Person {
  readonly to: Sender;
  /** The host at which the provider reaches us, for a link. */
  readonly host: string;
  /** When they last wrote, by the earlier of the two clocks: from it the hours are counted in which they may be written to. */
  readonly at: number;
  readonly locale: string;
  readonly sessionId: string;
  /** They were told in this conversation what they talk to. */
  readonly noticed?: boolean;
  /** They were asked in this conversation for the consents that are missing. */
  readonly asked?: boolean;
  /** They were told that what they write waits for their answer. */
  readonly reminded?: boolean;
  readonly card?: KeptCard;
  /** The last answer: when its turn began, and the references of its messages. */
  readonly last?: { readonly startedAt: number; readonly refs: readonly string[] };
  readonly signedIn?: SignedIn;
  /** The digest of the link that was sent last. */
  readonly signing?: { readonly link: string; readonly until: number };
  /** Somebody went through a link: the digits its page shows, as a digest, and who it was. Another link takes nothing from them. */
  readonly awaits?: { readonly digits: string; readonly until: number; readonly tries: number; readonly who: SignedIn };
  /** When they were last told that only text can be read. */
  readonly toldAt?: number;
  /** The messages of people they were told are waiting. */
  readonly waits?: readonly string[];
}

export interface PeopleDeps {
  readonly kv: KeyValueStore;
  readonly keys: Pick<TenantKeysPort, 'digest'>;
  readonly crypto: Pick<CryptoRegistry, 'hash' | 'randomToken'>;
  readonly now: () => number;
}

const isConflict = (error: unknown): boolean => isPlatformError(error) && error.code === ErrorCodes.CONFLICT;

export interface People {
  /** The id of a line: from the provider's own id of the person where there is one, which ends with their number. */
  idOf(scope: TenantScope, from: Sender): Promise<string>;
  /** The line of a number, for staff who were given one. */
  find(scope: TenantScope, number: string): Promise<string>;
  /** Notes which line a number has, where the line is not named after it. */
  remember(scope: TenantScope, line: string, from: Sender): Promise<void>;
  get(scope: TenantScope, line: string): Promise<Person | undefined>;
  /** Changes the record over what is there. `undefined` from `make` leaves it; there is nothing to change when it is gone. */
  change(scope: TenantScope, line: string, make: (now: Person) => Person | undefined): Promise<Person | undefined>;
  /** Makes the record of somebody who writes for the first time, or notes that they wrote. The language is that of the beginning. */
  met(scope: TenantScope, line: string, seen: Pick<Person, 'to' | 'host' | 'at' | 'locale'>): Promise<Person>;
  forget(scope: TenantScope, line: string): Promise<number>;
  /** The lines on which this customer signed in lately. */
  linesOf(scope: TenantScope, customerId: string): Promise<readonly string[]>;
  link(scope: TenantScope, customerId: string, line: string): Promise<void>;
  newSession(): string;
}

/**
 * A record without what is over. Nobody reads what is over, and whoever writes the record writes it
 * without: so a sign-in, or digits nobody typed, do not stay for as long as somebody goes on writing.
 */
export function inForce({ signedIn, signing, awaits, ...rest }: Person, now: number): Person {
  const begun = { ...(signing && signing.until > now ? { signing } : {}), ...(awaits && awaits.until > now ? { awaits } : {}) };
  if (!signedIn || signedIn.until > now) return { ...rest, ...begun, ...(signedIn ? { signedIn } : {}) };
  const { to, host, at, locale, noticed } = rest;
  return { to, host, at, locale, sessionId: signedIn.next, ...(noticed === undefined ? {} : { noticed }), ...begun };
}
/** The sign-in that holds now. */
export const signedInNow = (person: Pick<Person, 'signedIn'> | undefined, now: number): SignedIn | undefined => (person?.signedIn && person.signedIn.until > now ? person.signedIn : undefined);
/** What the line is called in keys. */
export const keyOf = (line: string): string => line.slice(LINE.length);
export const lineOf = (key: string): string => `${LINE}${key}`;
export const isLine = (id: string | undefined): id is string => id !== undefined && /^[a-h]{44}$/.test(id.slice(LINE.length)) && id.startsWith(LINE);

interface Shelf {
  readonly read: () => Promise<{ readonly person?: Person; readonly version: number }>;
  readonly write: (person: Person, ifVersion: number) => Promise<number>;
}
async function changeOver({ read, write }: Shelf, make: (now: Person | undefined) => Person | undefined): Promise<Person | undefined> {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const { person, version } = await read();
    const next = make(person);
    if (next === undefined) return person;
    try {
      await write(next, version);
      return next;
    } catch (error) {
      if (!isConflict(error)) throw error;
    }
  }
  throw new PlatformError(ErrorCodes.CONFLICT, 'whatsapp: the conversation changes too often');
}

/** From a customer to the lines they signed in on, and from a line to these entries: whoever erases a line finds them also when the record says nothing of the customer any more. */
function links(kv: KeyValueStore, crypto: Pick<CryptoRegistry, 'hash'>): Pick<People, 'link' | 'linesOf'> & { readonly unlink: (scope: TenantScope, line: string) => Promise<void> } {
  const index = createPersonIndex(kv, crypto, LINKED);
  return {
    async link(scope, customerId, line) {
      await kv.set(scope, LINKED, `${keyOf(line)}.${personKey(crypto, scope, customerId)}`, 1, { ttlMs: LINKED_MS });
      await index.add(scope, customerId, keyOf(line), { ttlMs: LINKED_MS });
    },
    linesOf: async (scope, customerId) => (await index.names(scope, customerId)).map(lineOf),
    async unlink(scope, line) {
      const { items } = await kv.list(scope, LINKED, { prefix: `${keyOf(line)}.`, limit: 500 });
      for (const { key } of items) {
        await index.removeKeyed(scope, key.slice(key.indexOf('.') + 1), keyOf(line));
        await kv.delete(scope, LINKED, key);
      }
    },
  };
}

export function createPeople({ kv, keys, crypto, now }: PeopleDeps): People {
  const digest = async (scope: TenantScope, text: string): Promise<string> => (await keys.digest(scope, 'line', text)).replace(/^[^:]*:/, '');
  const named = async (scope: TenantScope, text: string): Promise<string> => lineId('whatsapp', await digest(scope, text));
  const newSession = (): string => `s_${crypto.randomToken(32)}`;
  const ttl = (person: Person): number => Math.max(HOUR, person.at + KEPT_MS - now());
  const read = async (scope: TenantScope, line: string): Promise<{ readonly person?: Person; readonly version: number }> => {
    const found = await kv.get<JsonObject>(scope, PEOPLE, keyOf(line));
    return found ? { person: inForce(found.value as unknown as Person, now()), version: found.version } : { version: 0 };
  };
  const write = (scope: TenantScope, line: string, person: Person, ifVersion: number): Promise<number> => kv.set(scope, PEOPLE, keyOf(line), person as unknown as JsonObject, { ifVersion, ttlMs: ttl(person) });

  const { link, unlink, linesOf } = links(kv, crypto);
  const over = (scope: TenantScope, line: string, make: (now: Person | undefined) => Person | undefined): Promise<Person | undefined> => changeOver({ read: () => read(scope, line), write: (person, version) => write(scope, line, person, version) }, make);
  return {
    newSession,
    idOf: (scope, { userId, number }) => named(scope, userId === undefined ? `number\n${number ?? ''}` : `user\n${userId}`),
    async find(scope, number) {
      const own = await named(scope, `number\n${number}`);
      const found = await kv.get<string>(scope, NUMBERS, keyOf(own));
      return found ? lineOf(found.value) : own;
    },
    async remember(scope, line, { userId, number }) {
      if (userId === undefined || number === undefined) return;
      const own = keyOf(await named(scope, `number\n${number}`));
      if ((await kv.get<string>(scope, NUMBERS, own))?.value !== keyOf(line)) {
        await kv.set(scope, NUMBERS, `${keyOf(line)}.${own}`, 1, { ttlMs: NUMBER_MS });
        await kv.set(scope, NUMBERS, own, keyOf(line), { ttlMs: NUMBER_MS });
      }
    },
    get: async (scope, line) => (await read(scope, line)).person,
    change: (scope, line, make) => over(scope, line, (person) => person && make(person)),
    async met(scope, line, seen) {
      const person = await over(scope, line, (old) => {
        if (!old) return { ...seen, sessionId: newSession() };
        // A conversation that was silent for a day is over: what was asked in it is asked again.
        if (seen.at - old.at > 24 * HOUR) return { ...seen, locale: old.locale, sessionId: newSession() };
        return { ...old, to: seen.to, host: seen.host, at: Math.max(old.at, seen.at) };
      });
      return person as Person;
    },
    async forget(scope, line) {
      let gone = 0;
      const { person } = await read(scope, line);
      await unlink(scope, line);
      if (await kv.delete(scope, PEOPLE, keyOf(line))) gone += 1;
      if (person?.signing) await kv.delete(scope, SIGNINS, person.signing.link);
      const { items } = await kv.list(scope, NUMBERS, { prefix: `${keyOf(line)}.`, limit: 500 });
      for (const { key } of items) {
        const number = key.slice(key.indexOf('.') + 1);
        const leads = await kv.get<string>(scope, NUMBERS, number);
        // It may be somebody else's by now, and is then the way to them.
        if (leads?.value === keyOf(line)) await kv.delete(scope, NUMBERS, number);
        if (await kv.delete(scope, NUMBERS, key)) gone += 1;
      }
      return gone;
    },
    linesOf, link,
  };
}
