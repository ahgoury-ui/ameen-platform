/**
 * How a line becomes a customer who has signed in. A link with a random code, once and for ten
 * minutes; the tenant's identity provider; and then eight digits that the page shows and the
 * customer types in the conversation. Without the digits a link would be a trap: whoever sends
 * theirs to somebody else would be signed in as them. Decision 0124.
 */
import { ErrorCodes, isPlatformError, isoTimestamp, type AuditLedgerPort, type Clock, type CryptoRegistry, type ErasurePort, type JsonObject, type KeyValueStore, type Principal, type TenantScope } from '@ameen/kernel';
import { SIGNINS, keyOf, lineOf, type Pressed, type People, type Person, type SignedIn } from './people.js';

const LINK_MS = 10 * 60_000;
const LONGEST_MS = 3_600_000;
const TRIES = 5;
const DIGITS = 8;

/** What is kept of a link: whose conversation it is for, and what the browser that opened it has to bring back. */
interface Link {
  readonly line: string;
  readonly until: number;
  readonly flow?: JsonObject;
}
export interface SigningDeps {
  readonly kv: KeyValueStore;
  readonly people: People;
  readonly crypto: Pick<CryptoRegistry, 'hash' | 'randomToken' | 'randomBytes' | 'constantTimeEqual'>;
  readonly clock: Clock;
  readonly ledger: Pick<AuditLedgerPort, 'append'>;
  readonly erasures: ErasurePort;
}
/** `late`: digits were waited for when the message was begun with, and are not any more. */
export type Typed = 'late' | { readonly wrong: { readonly digits: string; readonly tries?: number } } | { readonly signedIn: SignedIn };

export interface Signing {
  /** A new code for the line. An earlier one is of no use any more. */
  offer(scope: TenantScope, line: string): Promise<string | undefined>;
  /** The link of a code, as long as it can be used. */
  open(scope: TenantScope, code: string): Promise<{ readonly link: Link; readonly person: Person } | undefined>;
  /** Notes what a browser has to bring back. */
  leave(scope: TenantScope, code: string, flow: JsonObject): Promise<boolean>;
  /** Somebody signed in: gives the digits to show. The link is used up by it. */
  arrive(scope: TenantScope, code: string, who: Principal, name: string | undefined): Promise<string | undefined>;
  /** Whether a text is digits, while digits are waited for. */
  awaits(person: Person, text: string): boolean;
  /** What was typed, when digits are waited for. `undefined`: they are not, or it is something else. Wrong ones are counted by whoever writes the answer to them. */
  type(scope: TenantScope, line: string, person: Person, text: string, item: { readonly id: string; readonly digits?: true }): Promise<Typed | undefined>;
  /** Ends a sign-in, and the conversation with it. `next`: the conversation that begins; when it has begun already, nothing is done. */
  end(scope: TenantScope, line: string, why: 'asked' | 'moved', next?: string): Promise<void>;
}

/** Digits as somebody types them: also Arabic ones, and with spaces between them. */
export function digitsIn(text: string): string | undefined {
  const plain = text.trim().replace(/[\u0660-\u0669]/g, (sign) => String(sign.charCodeAt(0) - 0x660)).replace(/[\u06f0-\u06f9]/g, (sign) => String(sign.charCodeAt(0) - 0x6f0)).replace(/[\s-]/g, '');
  return new RegExp(`^\\d{${DIGITS}}$`).test(plain) ? plain : undefined;
}
const SIGN_OUT = new Set(['sign out', 'signout', 'log out', 'logout', 'تسجيل الخروج', 'تسجيل خروج']);
export const asksToSignOut = (input: Pressed): boolean => input.kind === 'text' && SIGN_OUT.has(input.text.trim().toLowerCase().replace(/[.!\u200e\u200f]/g, '').replace(/\s+/g, ' '));

class Links implements Signing {
  readonly #deps: SigningDeps;

  constructor(deps: SigningDeps) {
    this.#deps = deps;
  }

  #now(): number {
    return this.#deps.clock.now();
  }

  #digest(code: string): string {
    return this.#deps.crypto.hash('sha-256', code).value;
  }

  #digitsDigest(line: string, digits: string): string {
    return this.#digest(`${line}\n${digits}`);
  }

  async #linkOf(scope: TenantScope, code: string): Promise<{ readonly link: Link; readonly version: number } | undefined> {
    if (!/^[A-Za-z0-9_-]{20,128}$/.test(code)) return undefined;
    const found = await this.#deps.kv.get<JsonObject>(scope, SIGNINS, this.#digest(code));
    return found && { link: found.value as unknown as Link, version: found.version };
  }

  /** Eight digits, each as likely as the other. */
  #random(): string {
    let digits = '';
    while (digits.length < DIGITS) for (const byte of this.#deps.crypto.randomBytes(16)) if (byte < 250 && digits.length < DIGITS) digits += String(byte % 10);
    return digits;
  }

  #note(scope: TenantScope, line: string, type: string, data: JsonObject, who = line): Promise<unknown> {
    return this.#deps.ledger.append(scope, { type, actor: { kind: 'customer', id: who }, subject: line, data, occurredAt: isoTimestamp(this.#deps.clock) });
  }

  async open(scope: TenantScope, code: string): Promise<{ readonly link: Link; readonly person: Person } | undefined> {
    const found = await this.#linkOf(scope, code);
    if (!found || found.link.until <= this.#now()) return undefined;
    const person = await this.#deps.people.get(scope, lineOf(found.link.line));
    // Only the last link counts, and only until somebody signed in by it.
    return person?.signing?.link === this.#digest(code) ? { link: found.link, person } : undefined;
  }

  async offer(scope: TenantScope, line: string): Promise<string | undefined> {
    const { kv, people, crypto } = this.#deps;
    const code = crypto.randomToken(32);
    const until = this.#now() + LINK_MS;
    const link: Link = { line: keyOf(line), until };
    await kv.set(scope, SIGNINS, this.#digest(code), link as unknown as JsonObject, { ttlMs: LINK_MS });
    let before: string | undefined;
    const person = await people.change(scope, line, (old) => {
      before = old.signing?.link;
      return { ...old, signing: { link: this.#digest(code), until } };
    });
    // Erased meanwhile, or replaced: the one that is of no use goes.
    const useless = person ? before : this.#digest(code);
    if (useless !== undefined) await kv.delete(scope, SIGNINS, useless);
    return person && code;
  }

  async leave(scope: TenantScope, code: string, flow: JsonObject): Promise<boolean> {
    const { kv } = this.#deps;
    const [there, found] = [await this.open(scope, code), await this.#linkOf(scope, code)];
    if (!there || !found) return false;
    await kv.set(scope, SIGNINS, this.#digest(code), { ...found.link, flow } as unknown as JsonObject, { ifVersion: found.version, ttlMs: Math.max(1, found.link.until - this.#now()) });
    return true;
  }

  async arrive(scope: TenantScope, code: string, who: Principal, name: string | undefined): Promise<string | undefined> {
    const { kv, people } = this.#deps;
    const found = await this.open(scope, code);
    if (!found) return undefined;
    const [digits, line, at] = [this.#random(), lineOf(found.link.line), this.#now()];
    const ends = Date.parse(who.expiresAt ?? '');
    const until = Math.min(at + LONGEST_MS, Number.isFinite(ends) ? ends : at + LONGEST_MS);
    let mine = false;
    await this.#ofCustomer(scope, line, who.id, () => people.change(scope, line, (old) => {
      // Of two browsers with one link, one signs in.
      mine = old.signing?.link === this.#digest(code);
      const { signing: _used, ...rest } = old;
      return mine ? { ...rest, awaits: { digits: this.#digitsDigest(line, digits), until: at + LINK_MS, tries: 0, who: { customerId: who.id, level: who.authLevel, ...(who.accessLabels ? { labels: [...who.accessLabels] } : {}), ...(name === undefined ? {} : { name }), since: who.authenticatedAt, until, next: people.newSession() } } } : undefined;
    }));
    await kv.delete(scope, SIGNINS, this.#digest(code));
    return mine ? digits : undefined;
  }

  /** Writes a customer into the record of a line, so that an erasure of the customer finds it there. */
  async #ofCustomer<T>(scope: TenantScope, line: string, customerId: string, write: () => Promise<T>): Promise<T> {
    const { people, erasures } = this.#deps;
    const stamp = await erasures.stamp(scope, customerId);
    await people.link(scope, customerId, line);
    const written = await write();
    try {
      await erasures.holds(scope, customerId, stamp);
    } catch (error) {
      if (isPlatformError(error) && error.code === ErrorCodes.CONFLICT) await people.forget(scope, line);
      throw error;
    }
    return written;
  }

  awaits({ awaits }: Person, text: string): boolean {
    return awaits !== undefined && awaits.until > this.#now() && digitsIn(text) !== undefined;
  }

  async type(scope: TenantScope, line: string, person: Person, text: string, item: { readonly id: string; readonly digits?: true }): Promise<Typed | undefined> {
    const { people, crypto } = this.#deps;
    const { awaits, signedIn } = person;
    if (signedIn?.by === item.id) return { signedIn };
    if (!awaits || !this.awaits(person, text)) return item.digits ? 'late' : undefined;
    const { who } = awaits;
    if (who.until <= this.#now()) return 'late';
    if (!crypto.constantTimeEqual(this.#digitsDigest(line, digitsIn(text) as string), awaits.digits)) {
      const tries = awaits.tries + 1;
      if (tries >= TRIES) await this.#note(scope, line, 'whatsapp.sign_in.refused', { reason: 'digits' });
      return { wrong: { digits: awaits.digits, ...(tries >= TRIES ? {} : { tries }) } };
    }
    await this.#note(scope, line, 'whatsapp.sign_in.begun', { level: who.level, until: new Date(who.until).toISOString() }, who.customerId);
    // Another conversation: nothing that was asked before is answered by whoever has signed in now.
    const next = await this.#ofCustomer(scope, line, who.customerId, () => people.change(scope, line, ({ to, host, at, locale }) => ({ to, host, at, locale, sessionId: people.newSession(), signedIn: { ...who, by: item.id } })));
    return next?.signedIn && { signedIn: next.signedIn };
  }

  async end(scope: TenantScope, line: string, why: 'asked' | 'moved', next = this.#deps.people.newSession()): Promise<void> {
    const { people } = this.#deps;
    const person = await people.get(scope, line);
    if (!person || person.sessionId === next) return;
    // On record before it is so: a process that stops in between leaves two records of it and not none.
    if (person.signedIn) await this.#note(scope, line, 'whatsapp.sign_in.ended', { why });
    await people.change(scope, line, ({ to, host, at, locale, noticed }) => ({ to, host, at, locale, sessionId: next, ...(noticed && why === 'asked' ? { noticed } : {}) }));
  }
}

export const createSigning = (deps: SigningDeps): Signing => new Links(deps);
