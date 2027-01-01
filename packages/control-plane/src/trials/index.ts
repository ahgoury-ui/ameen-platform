/**
 * Trials that nobody of the operator's makes: the way from an address to a tenant in service. Off
 * until two people turn it on. Everything a visitor sends comes through here, and the limits are
 * asked before anything is done for it. See decision 0128 and docs/guides/trials.md.
 */
import { platformScope, type Locale, type LocalizedText } from '@ameen/kernel';
import type { ControlPlaneDeps } from '../deps.js';
import { invalid } from '../input.js';
import type { TenantUsage } from '../metering/usage.js';
import type { PlatformKinds } from '../platform/kinds.js';
import type { Tenants } from '../platform/tenants.js';
import { createEnds, type Ends } from './end.js';
import { linkLetter } from './letters.js';
import { makeTrial } from './make.js';
import { LINK_MS, createBook, type Book } from './records.js';
import type { SignUp } from './settings.js';

const LOCALES: readonly Locale[] = ['en', 'ar'];
const DAY_MS = 86_400_000;
/** Plain addresses: no name beside one, no second one, nothing that a header would read as its end. */
const ADDRESS = /^[A-Za-z0-9][A-Za-z0-9._%+'-]{0,63}@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,24}$/;

export interface Asked {
  readonly address: string;
  readonly pack: string;
  readonly locale: string;
  /** Where the request came from, as the limits count it. */
  readonly network: string;
  /** What only the browser that asks holds. */
  readonly browser: string;
}
/** What the page says. Nothing in it is about the one address: who had too many letters hears the same. */
export type Answered = 'sent' | 'full' | 'closed' | 'network' | 'day';
export interface Offer {
  readonly open: boolean;
  readonly days: number;
  readonly packs: readonly { readonly id: string; readonly title: LocalizedText }[];
}
export interface Trials extends Ends {
  offer(): Promise<Offer>;
  ask(asked: Asked): Promise<Answered>;
  /** What the page behind the link says before anything is done. `address`: in part, for a browser that did not ask. */
  look(code: string, browser: string): Promise<{ readonly address: string; readonly asked: boolean; readonly pack: string; readonly locale: string } | undefined>;
  /** Makes the trial, or leads back to the one that is there. */
  open(code: string, browser: string): Promise<{ readonly is: 'open'; readonly id: string } | { readonly is: 'gone' | 'full' | 'closed' }>;
  /** When the letters that were being sent are out. */
  settled(): Promise<void>;
}

const inPart = (address: string): string => `${address.slice(0, 1)}…${address.slice(address.indexOf('@'))}`;

export interface Parts {
  readonly tenants: Tenants;
  readonly usage: TenantUsage;
  readonly kinds: Pick<PlatformKinds, 'catalogue' | 'shelf'>;
}

class SignUps {
  readonly #deps: ControlPlaneDeps;
  readonly #signUp: SignUp;
  readonly #book: Book;
  readonly #parts: Parts;
  readonly #letters: Set<Promise<void>>;

  constructor(deps: ControlPlaneDeps, signUp: SignUp, book: Book, parts: Parts, letters: Set<Promise<void>>) {
    this.#deps = deps;
    this.#signUp = signUp;
    this.#book = book;
    this.#parts = parts;
    this.#letters = letters;
  }

  /** After the answer: how long a letter takes says nothing to who asked, and neither does one that fails. */
  #send(link: { readonly address: string; readonly who: string; readonly pack: string; readonly locale: Locale }, browser: string): void {
    const { mail, url } = this.#signUp;
    const sent = (async () => {
      const code = await this.#book.links.make(link, browser);
      await mail.send(platformScope(), linkLetter(link.address, { id: this.#deps.crypto.randomToken(16), locale: link.locale, url: url(code), minutes: LINK_MS / 60_000 }));
    })().catch((error: unknown) => this.#deps.onTrialTrouble('a letter with a link', error)).finally(() => this.#letters.delete(sent));
    this.#letters.add(sent);
  }

  async ask({ address, pack, locale, network, browser }: Asked): Promise<Answered> {
    const { settings } = this.#signUp;
    const { counts, places, addresses, opened } = this.#book;
    const [to, chosen] = [address.trim(), LOCALES.find((one) => one === locale)];
    if (to.length > 254 || !ADDRESS.test(to)) throw invalid('this is not an address for mails');
    if (!settings.packs.includes(pack) || chosen === undefined) throw invalid('there is no such pack or language');
    if (!(await opened.read())?.value.open) return 'closed';
    if (!(await counts.within('network', network, settings.perNetwork))) return 'network';
    const who = await this.#book.whoIs(to);
    const { names, made } = await places.read();
    const isFull = Object.keys(names).length >= settings.atOnce || made >= settings.perDay;
    const isKnown = (await addresses.get(who)) !== undefined;
    const isWithin = await counts.within('address', who, settings.perAddress);
    // Counted for everybody, whether a letter goes out or not: the answer would tell which it was.
    if (!(await counts.within('mails', '', settings.mailsPerDay))) return 'day';
    // Whoever has a trial is written to also when it is full. The page says the same to both.
    if (isWithin && (isKnown || !isFull)) this.#send({ address: to, who, pack, locale: chosen }, browser);
    return isFull ? 'full' : 'sent';
  }

  async open(code: string, browser: string): Promise<Awaited<ReturnType<Trials['open']>>> {
    const { clock, trust } = this.#deps;
    const { settings } = this.#signUp;
    const { links, addresses, places, records, opened, newId } = this.#book;
    const way = await opened.read();
    if (!way?.value.open) return { is: 'closed' };
    const link = await links.use(code, browser);
    if (!link) return { is: 'gone' };
    const { who, address, pack, locale } = link;
    // One that is ending has let go of its address, or is about to: then there is nothing to go back to.
    const id = link.trial ?? (await addresses.give(who, newId()));
    if ((await addresses.get(who))?.value.id !== id) return { is: 'gone' };
    if (!(await records.get(id))) {
      if (!(await places.take(id, settings))) {
        await addresses.forget(who, id);
        return { is: 'full' };
      }
      const at = new Date(clock.now()).toISOString();
      const after = (await trust.ledger.read(platformScope(), { limit: 1 })).bounds.last;
      await records.add(id, { state: 'making', who, address, pack, locale, plan: way.value.plan, madeAt: at, touchedAt: at, endsAt: new Date(clock.now() + settings.days * DAY_MS).toISOString(), after });
    }
    // A place without a record is taken for left over after a while. Whoever was slow in between asks for one again.
    if (!(await places.take(id, settings))) return { is: 'full' };
    // Written once more if it was let go of because there was no place a moment ago.
    if ((await addresses.give(who, id)) !== id || !(await links.leadsTo(code, id))) return { is: 'gone' };
    return (await makeTrial(this.#deps, settings, { book: this.#book, catalogue: this.#parts.kinds.catalogue }, id)) ? { is: 'open', id } : { is: 'gone' };
  }
}

export interface TrialsAnd extends Trials {
  readonly book: Book;
}

export function createTrials(deps: ControlPlaneDeps, parts: Parts): TrialsAnd {
  const { signUp, packs } = deps;
  const book = createBook(deps);
  const letters = new Set<Promise<void>>();
  const way = signUp && new SignUps(deps, signUp, book, parts, letters);
  return Object.freeze({
    book,
    ...createEnds({ deps, book, tenants: parts.tenants, usage: parts.usage, shelf: parts.kinds.shelf }),
    async offer() {
      if (!signUp) return { open: false, days: 0, packs: [] };
      const offered = signUp.settings.packs.flatMap((id) => ((pack) => (pack ? [{ id, title: pack.content.manifest.displayName }] : []))(packs.find((one) => one.id === id)));
      return { open: (await book.opened.read())?.value.open === true, days: signUp.settings.days, packs: offered };
    },
    ask: async (asked) => (way ? way.ask(asked) : 'closed'),
    async look(code, browser) {
      const seen = way && (await book.links.look(code, browser));
      return seen && { address: seen.asked ? seen.link.address : inPart(seen.link.address), asked: seen.asked, pack: seen.link.pack, locale: seen.link.locale };
    },
    open: async (code, browser) => (way ? way.open(code, browser) : { is: 'closed' }),
    settled: async () => void (await Promise.all([...letters])),
  } satisfies TrialsAnd);
}
