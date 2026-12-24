/**
 * Which fields of structured data hold personal values, by their name. The rule and the lists are
 * in docs/decisions/0023-anonymisation.md: keep the two alike. Words of one industry are not among
 * them; packs and operators add those.
 */
import type { PersonalKind } from './detect.js';
import { fold } from './fold.js';

const words = (text: string): string[] => text.split(' ').map((word) => fold(word).text);

/** One of these words anywhere in the name of a field makes its value personal. */
const PERSONAL: readonly (readonly [PersonalKind, string])[] = [
  ['PERSON', 'name surname forename nickname username recipient payee payer cardholder holder contact owner spouse addressee signatory sender receiver nominee maiden اسم الاسم اسمه'],
  ['ADDRESS', 'address street city town zip zipcode postcode postal apartment latitude longitude عنوان العنوان شارع الشارع مدينة المدينة'],
  ['PHONE', 'phone tel telephone mobile msisdn whatsapp fax cell cellphone هاتف الهاتف جوال الجوال موبايل'],
  ['EMAIL', 'email mail البريد الايميل'],
  ['ACCOUNT', 'account acct حساب الحساب'],
  ['ID', 'passport national nationality ssn nin emirates identity licence license iqama جواز هوية الهوية'],
  ['DATE', 'birth birthday birthdate dob born الميلاد'],
  ['SECRET', 'password passcode pin cvv cvc otp'],
];
const KINDS: ReadonlyMap<string, PersonalKind> = new Map(PERSONAL.flatMap(([kind, list]) => words(list).map((word) => [word, kind] as const)));
/** Personal as the last word only: `customer_last` is a name, `lastLogin` is not. */
const AT_END: ReadonlySet<string> = new Set(words('first last middle given family'));
/** Two words that are personal only together. */
const PAIRS: readonly (readonly [PersonalKind, string, string])[] = [
  ['ID', 'id tax customer client citizen resident personal', 'number no num nr card id'],
  ['CARD', 'card', 'number no num nr'],
];
/** With one of these, `name` is the name of a thing. */
const THINGS: ReadonlySet<string> = new Set(words('product item file host domain event plan brand action tool field column table service category channel currency country store shop branch company organisation organization department team project role status type template campaign device app application room order package model queue locale language day month class'));
/** A name that ends with one of these is about the value and does not hold it: `emailVerified`, `accountStatus`. */
const ABOUT: ReadonlySet<string> = new Set(words('type status state count reason format currency balance limit total method channel preference preferred verified updated created enabled active at seen login length max min required valid'));
const OTHER = words('number no num nr code line customer client user full date of id home work billing shipping delivery primary secondary legal personal tax card citizen resident on');
const VOCABULARY: ReadonlySet<string> = new Set([...KINDS.keys(), ...AT_END, ...THINGS, ...ABOUT, ...OTHER]);
const MAX_GLUED = 48;

const singular = (word: string): string => (VOCABULARY.has(word) ? word : [word.slice(0, -1), word.slice(0, -2)].find((shorter, cut) => word.endsWith(['s', 'es'][cut] as string) && VOCABULARY.has(shorter)) ?? word);

/** `homephonenumber` as its words, when it consists of nothing but known ones; the fewest of them. */
function unglued(word: string): string[] {
  if (VOCABULARY.has(singular(word)) || word.length > MAX_GLUED) return [singular(word)];
  const best: (string[] | undefined)[] = [[]];
  for (let end = 1; end <= word.length; end += 1) {
    for (let from = 0; from < end; from += 1) {
      const [before, last] = [best[from], singular(word.slice(from, end))];
      if (before && VOCABULARY.has(last) && (best[end]?.length ?? Infinity) > before.length + 1) best[end] = [...before, last];
    }
  }
  // `payername`, `heirname`: the name of somebody, whoever that is.
  return best[word.length] ?? (/.name$/.test(word) ? [word.slice(0, -4), 'name'] : [word]);
}

/** The words of a field name: cut at capitals, digits and signs. */
export function wordsOf(name: string): string[] {
  const parts = fold(name).text.match(/\p{Lu}+(?!\p{Ll})|\p{Lu}?\p{Ll}+|\p{Lo}+/gu) ?? [];
  return parts.flatMap((part) => unglued(part.toLowerCase()));
}

function kindByName(list: readonly string[]): PersonalKind | undefined {
  const last = list.at(-1);
  if (last === undefined || ABOUT.has(last)) return undefined;
  for (const [index, word] of list.entries()) {
    const pair = PAIRS.find(([, first, second]) => first.split(' ').includes(word) && second.split(' ').includes(list[index + 1] ?? '') && word !== list[index + 1]);
    if (pair) return pair[0];
  }
  const kinds = list.filter((word) => word !== 'name' || !list.some((other) => THINGS.has(other))).map((word) => KINDS.get(word));
  // `phoneNumberOfContact`: what the value looks like says more than whose it is.
  return kinds.find((kind) => kind !== undefined && kind !== 'PERSON') ?? kinds.find((kind) => kind !== undefined) ?? (AT_END.has(last) ? 'PERSON' : undefined);
}

/** Added and declared names are compared whole, without case and signs. */
const same = (name: string): string => fold(name).text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
/** An object under one of these is a thing with a number, such as an account with its balance: only its number is personal. */
const NUMBERED: ReadonlySet<PersonalKind> = new Set(['ACCOUNT', 'CARD', 'ID']);
const ITS_NUMBER: ReadonlySet<string> = new Set(['number', 'no', 'num', 'nr', 'id', 'value', 'code']);

/** What the fields around a value say about it. */
export interface FieldContext {
  /** The value is personal, whatever it looks like. */
  readonly kind?: PersonalKind;
  /** The value belongs to a numbered thing of this kind. */
  readonly under?: PersonalKind;
  /** A tool declared that numbers here are not personal. */
  readonly plain?: boolean;
}
export const NO_CONTEXT: FieldContext = Object.freeze({});

export interface DeclaredFields {
  readonly personalFields?: readonly string[];
  readonly plainFields?: readonly string[];
}

/** The rule above with what the operator, the tenant and a tool add to it. */
export class FieldRules {
  readonly #added: ReadonlySet<string>;
  readonly #declared: ReadonlySet<string>;
  readonly #plain: ReadonlySet<string>;
  readonly #known = new Map<string, PersonalKind | undefined>();

  /** `added` always holds. What a tool declares as plain is taken out of the built-in rule only. */
  constructor(added: readonly string[] = [], tool: DeclaredFields = {}) {
    this.#added = new Set(added.map(same));
    this.#declared = new Set((tool.personalFields ?? []).map(same));
    this.#plain = new Set((tool.plainFields ?? []).map(same));
  }

  kindOf(name: string): PersonalKind | undefined {
    if (this.#known.has(name)) return this.#known.get(name);
    const [key, built] = [same(name), kindByName(wordsOf(name))];
    const kind = this.#isAdded(key) ? (built ?? 'PERSON') : this.#plain.has(key) ? undefined : built;
    this.#known.set(name, kind);
    return kind;
  }

  #isAdded(key: string): boolean {
    return this.#added.has(key) || this.#declared.has(key);
  }

  /** The context of a field inside an object that has a context of its own. */
  below(name: string, outer: FieldContext): FieldContext {
    const key = same(name);
    if (this.#plain.has(key) && !this.#isAdded(key)) return { plain: true };
    const own = this.kindOf(name);
    if (own) return { kind: own };
    const under = outer.under ?? (outer.kind && NUMBERED.has(outer.kind) ? outer.kind : undefined);
    if (!under) return outer;
    return ITS_NUMBER.has(wordsOf(name).at(-1) ?? '') ? { kind: under } : { under };
  }
}
