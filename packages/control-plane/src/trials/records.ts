/**
 * What the platform keeps of trials: one record for each, the places there are, whether sign-up is
 * open, which trial an address has, the links that were mailed, and how often somebody asked. All
 * of it is the platform's own. An address is in the link and in the record, and nowhere else;
 * what finds and counts it is a digest under a key of the store. See decision 0128.
 */
import { ErrorCodes, PlatformError, isPlatformError, isoTimestamp, platformScope, type ActorRef, type Clock, type CryptoRegistry, type JsonObject, type Locale, type PlatformScope, type StoragePort, type TenantScope } from '@ameen/kernel';

/** Collections and namespaces of the platform's own scope. */
export const TRIALS = 'control.trials';
export const SIGN_UP_STATE = 'control.trials.state';
export const TRIAL_ADDRESSES = 'control.trials.addresses';
export const TRIAL_LINKS = 'control.trials.links';
export const TRIAL_COUNTS = 'control.trials.counts';

const PLACES = 'places';
const SWITCH = 'switch';
const DAY_MS = 86_400_000;
export const LINK_MS = 30 * 60_000;

export type Ending = 'time' | 'person' | 'operator' | 'unfinished';
export interface TrialRecord {
  readonly state: 'making' | 'open' | 'ending';
  /** The digest its address is found by, until it ends. */
  readonly who?: string;
  readonly address?: string;
  readonly pack: string;
  readonly locale: Locale;
  readonly plan: { readonly id: string; readonly version: number };
  readonly madeAt: string;
  /** When somebody last went on with making it. */
  readonly touchedAt: string;
  readonly endsAt: string;
  /** The last record of the platform's ledger before this: from there on its own are looked for. */
  readonly after: number;
  /** When a server took it on to write that the end is near, and whether that letter is out. */
  readonly warning?: string;
  readonly warned?: true;
  /** When a server first found its days over. A second look has to find the same before it ends by that. */
  readonly over?: string;
  readonly ending?: { readonly why: Ending; readonly by: ActorRef; readonly said?: string };
}
export interface Held<T> {
  readonly value: T;
  readonly version: number;
}
/** What was asked for on the page, until the link is over. */
export interface Link {
  readonly address: string;
  readonly who: string;
  readonly pack: string;
  readonly locale: Locale;
  /** The browser that asked, as a digest. */
  readonly browser: string;
  readonly until: string;
  /** The browser that went in first: nobody else does after it. */
  readonly usedBy?: string;
  readonly trial?: string;
}
export interface Switch {
  readonly open: boolean;
  readonly plan: { readonly id: string; readonly version: number };
  readonly changeId: string;
  /** Who closed it and why, also when the server stopped before that was on record. */
  readonly closed?: { readonly by: ActorRef; readonly reason: string };
}
interface Places {
  readonly names: Readonly<Record<string, string>>;
  readonly day: string;
  /** How many were made on that day. */
  readonly made: number;
}

export interface BookDeps {
  readonly storage: Pick<StoragePort, 'documents' | 'kv'>;
  readonly reservedScope: (scope: PlatformScope) => TenantScope;
  readonly clock: Clock;
  readonly crypto: CryptoRegistry;
  /** A digest under a key of the store that nobody reads outside of it. */
  readonly keyed: (purpose: string, text: string) => Promise<string>;
}

export const isConflict = (error: unknown): boolean => isPlatformError(error) && error.code === ErrorCodes.CONFLICT;
export const busy = (): PlatformError => new PlatformError(ErrorCodes.UNAVAILABLE, 'control plane: others are writing the same at this moment');
const json = (value: object): JsonObject => JSON.parse(JSON.stringify(value)) as JsonObject;
const TRIES = 20;

export type Book = ReturnType<typeof createBook>;

/** The records themselves, each written over the version that was read. */
function recordsOf({ storage: { documents }, reservedScope }: BookDeps) {
  const home = (): TenantScope => reservedScope(platformScope());
  const get = async (id: string): Promise<Held<TrialRecord> | undefined> => ((found) => found && { value: found.value as unknown as TrialRecord, version: found.version })(await documents.get<JsonObject>(home(), TRIALS, id));
  return {
    get,
    /** Nothing happens when there is one already. */
    add: async (id: string, record: TrialRecord): Promise<void> => void (await documents.put(home(), TRIALS, id, json(record), { ifVersion: 0 }).catch((error: unknown) => {
      if (!isConflict(error)) throw error;
    })),
    /** What `next` makes of the record as it is, however many write at once. `undefined` from it, or no record, changes nothing. */
    async change(id: string, next: (record: TrialRecord) => TrialRecord | undefined): Promise<TrialRecord | undefined> {
      for (let tries = 0; tries < TRIES; tries += 1) {
        const held = await get(id);
        const wanted = held && next(held.value);
        if (!held || !wanted) return undefined;
        const won = await documents.put(home(), TRIALS, id, json(wanted), { ifVersion: held.version }).then(() => true, (error: unknown) => {
          if (isConflict(error)) return false;
          throw error;
        });
        if (won) return wanted;
      }
      throw busy();
    },
    remove: async (id: string): Promise<void> => void (await documents.delete(home(), TRIALS, id)),
    /** All of them: there are no more than there are places, and a few that are being cleaned up. */
    async all(): Promise<readonly { readonly id: string; readonly record: TrialRecord }[]> {
      const found: { readonly id: string; readonly record: TrialRecord }[] = [];
      for (let cursor: string | undefined; ;) {
        const page = await documents.query<JsonObject>(home(), TRIALS, { limit: 100, ...(cursor === undefined ? {} : { cursor }) });
        found.push(...page.items.map(({ id, value }) => ({ id, record: value as unknown as TrialRecord })));
        if (page.cursor === undefined) return found;
        cursor = page.cursor;
      }
    },
  };
}

/** The places are names in one document, so that the last one is taken once however many servers reach for it. */
function placesOf({ storage: { documents }, reservedScope, clock }: BookDeps) {
  const home = (): TenantScope => reservedScope(platformScope());
  const today = (): string => isoTimestamp(clock).slice(0, 10);
  async function read(): Promise<Held<Places>> {
    const found = await documents.get<JsonObject>(home(), SIGN_UP_STATE, PLACES);
    const { names, day, made } = (found?.value as unknown as Places | undefined) ?? { names: {}, day: today(), made: 0 };
    return { value: day === today() ? { names, day, made } : { names, day: today(), made: 0 }, version: found?.version ?? 0 };
  }
  const write = async (next: (places: Places) => Places | undefined): Promise<boolean> => {
    for (let tries = 0; tries < TRIES; tries += 1) {
      const { value, version } = await read();
      const wanted = next(value);
      if (!wanted) return false;
      try {
        await documents.put(home(), SIGN_UP_STATE, PLACES, json(wanted), { ifVersion: version });
        return true;
      } catch (error) {
        if (!isConflict(error)) throw error;
      }
    }
    throw busy();
  };
  return {
    read: async (): Promise<Places> => (await read()).value,
    /** Whether the trial has a place now. One that had it keeps it, with the time of now: whoever read the place before this does not free it any more. */
    async take(id: string, { atOnce, perDay }: { readonly atOnce: number; readonly perDay: number }): Promise<boolean> {
      let had = false;
      const taken = await write(({ names, day, made }) => {
        had = Object.hasOwn(names, id);
        if (had) return { names: { ...names, [id]: isoTimestamp(clock) }, day, made };
        return Object.keys(names).length >= atOnce || made >= perDay ? undefined : { names: { ...names, [id]: isoTimestamp(clock) }, day, made: made + 1 };
      });
      return taken || had;
    },
    /** `taken`: only as it was read then. */
    free: async (id: string, taken?: string): Promise<void> => void (await write(({ names, ...rest }) => (Object.hasOwn(names, id) && (taken === undefined || names[id] === taken) ? { ...rest, names: Object.fromEntries(Object.entries(names).filter(([name]) => name !== id)) } : undefined))),
  };
}

/** Which trial an address has. Only one can be written, and it is removed only as it was read. */
function addressesOf({ storage: { kv }, reservedScope, clock }: BookDeps) {
  const home = (): TenantScope => reservedScope(platformScope());
  const get = async (who: string): Promise<Held<{ readonly id: string; readonly at: string }> | undefined> => kv.get<{ id: string; at: string }>(home(), TRIAL_ADDRESSES, who);
  return {
    get,
    /** The trial of this address: the one it has, or this one. Given again it is written anew: whoever read it before this does not remove it any more. */
    async give(who: string, id: string): Promise<string> {
      for (let tries = 0; tries < TRIES; tries += 1) {
        const held = await get(who);
        if (held && held.value.id !== id) return held.value.id;
        try {
          await kv.set(home(), TRIAL_ADDRESSES, who, { id, at: isoTimestamp(clock) }, { ifVersion: held?.version ?? 0 });
          return id;
        } catch (error) {
          if (!isConflict(error)) throw error;
        }
      }
      throw busy();
    },
    /** `read`: only in the version that was read then. */
    async forget(who: string, id: string, read?: number): Promise<void> {
      const held = await get(who);
      if (held?.value.id === id && (read === undefined || held.version === read)) await kv.delete(home(), TRIAL_ADDRESSES, who, { ifVersion: held.version });
    },
    /** Those that have been there since before a time. */
    async olderThan(time: number): Promise<readonly { readonly who: string; readonly id: string; readonly version: number }[]> {
      const found: { readonly who: string; readonly id: string; readonly version: number }[] = [];
      for (let cursor: string | undefined; ;) {
        const page = await kv.list(home(), TRIAL_ADDRESSES, { limit: 100, ...(cursor === undefined ? {} : { cursor }) });
        for (const { key, value, version } of page.items) {
          const { id, at } = value as { id: string; at: string };
          if (Date.parse(at) < time) found.push({ who: key, id, version });
        }
        if (page.cursor === undefined) return found;
        cursor = page.cursor;
      }
    },
  };
}

/** The links of the letters, kept under a digest: whoever reads the store opens nothing with it. */
function linksOf({ storage: { kv }, reservedScope, clock, crypto }: BookDeps) {
  const home = (): TenantScope => reservedScope(platformScope());
  const nameOf = (code: string): string => crypto.hash('sha-256', `sign-up\n${code}`).value;
  const left = ({ until }: Link): number => Date.parse(until) - clock.now();
  const read = async (code: string): Promise<Held<Link> | undefined> => {
    const held = await kv.get<JsonObject>(home(), TRIAL_LINKS, nameOf(code));
    return held && left(held.value as unknown as Link) > 0 ? { value: held.value as unknown as Link, version: held.version } : undefined;
  };
  async function change(code: string, next: (link: Link) => Link | undefined): Promise<Link | undefined> {
    for (let tries = 0; tries < TRIES; tries += 1) {
      const held = await read(code);
      const wanted = held && next(held.value);
      if (!held || !wanted) return undefined;
      if (wanted === held.value) return wanted;
      try {
        await kv.set(home(), TRIAL_LINKS, nameOf(code), json(wanted), { ifVersion: held.version, ttlMs: Math.max(1, left(wanted)) });
        return wanted;
      } catch (error) {
        if (!isConflict(error)) throw error;
      }
    }
    throw busy();
  }
  const isFor = (link: Link, browser: string): boolean => link.usedBy === undefined || link.usedBy === nameOf(browser);
  return {
    async make(link: Omit<Link, 'until' | 'browser'>, browser: string): Promise<string> {
      const code = crypto.randomToken(32);
      await kv.set(home(), TRIAL_LINKS, nameOf(code), json({ ...link, browser: nameOf(browser), until: new Date(clock.now() + LINK_MS).toISOString() }), { ifVersion: 0, ttlMs: LINK_MS });
      return code;
    },
    /** A link as the browser that holds it may see it. */
    async look(code: string, browser: string): Promise<{ readonly link: Link; readonly asked: boolean } | undefined> {
      const held = await read(code);
      return held && isFor(held.value, browser) ? { link: held.value, asked: held.value.browser === nameOf(browser) } : undefined;
    },
    use: async (code: string, browser: string) => change(code, (link) => (!isFor(link, browser) ? undefined : link.usedBy === undefined ? { ...link, usedBy: nameOf(browser) } : link)),
    /** Which trial it led to: it leads to no other afterwards. */
    leadsTo: async (code: string, trial: string) => change(code, (link) => (link.trial === undefined ? { ...link, trial } : link.trial === trial ? link : undefined)),
  };
}

function countsOf({ storage: { kv }, reservedScope, clock, keyed }: BookDeps) {
  const home = (): TenantScope => reservedScope(platformScope());
  return {
    /** Counts one more today, and says whether that is within the limit. */
    async within(what: 'network' | 'address' | 'mails', text: string, most: number): Promise<boolean> {
      const name = `${isoTimestamp(clock).slice(0, 10)}:${what}:${text === '' ? '' : await keyed(`sign-up.${what}`, text)}`;
      return (await kv.increment(home(), TRIAL_COUNTS, name, 1, { ttlMs: DAY_MS })) <= most;
    },
  };
}

function switchOf({ storage: { documents }, reservedScope }: BookDeps) {
  const home = (): TenantScope => reservedScope(platformScope());
  const read = async (): Promise<Held<Switch> | undefined> => ((found) => found && { value: found.value as unknown as Switch, version: found.version })(await documents.get<JsonObject>(home(), SIGN_UP_STATE, SWITCH));
  return { read, write: async (value: Switch, version: number): Promise<void> => void (await documents.put(home(), SIGN_UP_STATE, SWITCH, json(value), { ifVersion: version })) };
}

export function createBook(deps: BookDeps) {
  const { crypto, keyed } = deps;
  return Object.freeze({
    records: recordsOf(deps), places: placesOf(deps), addresses: addressesOf(deps), links: linksOf(deps), counts: countsOf(deps), opened: switchOf(deps),
    /** One person is one address, whatever they add to its name after a plus. */
    whoIs: (address: string): Promise<string> => keyed('sign-up.address', address.toLowerCase().replace(/\+[^@]*(?=@)/, '')),
    newId(): string {
      const letters = 'abcdefghijklmnopqrstuvwxyz234567';
      return `trial-${[...crypto.randomBytes(16)].map((byte) => letters[byte & 31]).join('')}`;
    },
  });
}
