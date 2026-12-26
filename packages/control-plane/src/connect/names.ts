/**
 * What the name of a field says about it. The burden is on the harmless side: a short closed list
 * of whole names says nothing about anybody, and every other name is suspected. A name is read
 * with what stands around it, so that `/customers/{id}` and `/body/customer/id` are what they are.
 * Words of one industry are not here: a pack brings them. Decision 0068.
 */
import type { ImportedField, ImportedOperation } from '@ameen/action-gateway';
import { personalKindOfField } from '@ameen/model-gateway';
import type { LoadedPack } from '@ameen/packs';

const listed = (words: string): ReadonlySet<string> => new Set(words.split(' '));

/** Whoever has one of these is a customer of the system, whatever the system calls them. */
const CUSTOMERS = listed('customer cust client user usr member guest subscriber consumer buyer shopper holder owner person behalf uid');
/** What stands for one thing among many. */
const IDENTIFIERS = listed('id ids no num nr nbr number ref reference code key uuid guid identifier');
/** What finds a person as well as a number does. */
const FINDS = listed('email mail phone mobile name login username handle of account acct acc by');
/** Whole names that say nothing about a person. Short, and closed: one that is missing here costs a look, one that is wrong costs a customer. */
const HARMLESS = listed('status state quantity qty count currency currencycode unit units size color colour weight sku page limit version language locale available stock success expecteddate createdat updatedat');
/** What a customer writes in their own words. It names nobody by itself. */
const OWN_WORDS = listed('note notes reason comment comments remark remarks message text');
/** Objects that only hold the answer. */
const WRAPPERS = listed('data result results response payload item items list record records entry entries body');
const NUMBERS = listed('account acct acc card cc pan');
/** Short for a telephone or a document of one person. Not among the words others are taken apart by: they are too short for that. */
const SHORT_NUMBERS = listed('contact mob ph tel nid eid tin ssn');
/** People a system may name beside its customer. Which of them is the one who signed in, nobody can tell from the word. */
const PARTIES = listed('payer debtor insured creditor payee recipient sender guarantor nominee signatory borrower lender delegate');
const SECRETS = listed('token secret pwd passphrase credential credentials jwt apikey cookie bearer authorization seed mnemonic nonce sid csrf xsrf');
/** Secrets wherever they stand in a name, unless the name only tells something about them. */
const ALWAYS_SECRET = listed('password passwd passcode passphrase pwd tpin mpin upin epin otp totp hotp mfa cvv cvc bearer jwt mnemonic csrf xsrf secret');
const ABOUT_A_SECRET = listed('required enabled sent expires expiry expired at on date time status state set updated changed length type channel method attempts count');
/** With one of these before it, a code, a link or a key opens something. */
const OPENS = listed('api access private secret signing encryption security verification verify otp pin door gate entry reset login signin activation unlock auth authorization authentication magic recovery backup temporary temp session safe onetime time seed pass');
const OPENERS = listed('code link url uri key pin token phrase seed answer question words');
const OF_A_SESSION = listed('id ids key ref reference handle identifier uuid guid');
/** At the end of a name: it may open something, and nobody can tell from the name whether it does. */
const MAY_OPEN = listed('code link url uri token key pin');

/** The words a pack adds, for what its industry calls its customers and their numbers. */
export interface Vocabulary {
  readonly customers: ReadonlySet<string>;
  readonly numbers: ReadonlySet<string>;
}
export const NONE: Vocabulary = { customers: new Set(), numbers: new Set() };

const vocabularies = new WeakMap<LoadedPack, Vocabulary>();
export function vocabularyOf(pack: LoadedPack): Vocabulary {
  const { customer = [], number = [] } = pack.content.manifest.fieldWords ?? {};
  const found = vocabularies.get(pack) ?? { customers: new Set(customer), numbers: new Set(number) };
  vocabularies.set(pack, found);
  return found;
}

const MAX_GLUED = 48;
const ALL = [...CUSTOMERS, ...IDENTIFIERS, ...FINDS, ...NUMBERS, ...PARTIES, ...SECRETS, ...ALWAYS_SECRET, ...OPENS, ...OPENERS].filter((word) => word.length > 1);

const glued = new WeakMap<Vocabulary, ReadonlySet<string>>();
function allOf(vocabulary: Vocabulary): ReadonlySet<string> {
  const found = glued.get(vocabulary) ?? new Set([...ALL, ...vocabulary.customers, ...vocabulary.numbers]);
  glued.set(vocabulary, found);
  return found;
}

/** `customerid` as its words, when it is nothing but known ones; the fewest of them. */
function unglued(word: string, vocabulary: Vocabulary): readonly string[] {
  const known = allOf(vocabulary);
  const singular = (one: string): string | undefined => (known.has(one) ? one : one.endsWith('s') && known.has(one.slice(0, -1)) ? one.slice(0, -1) : undefined);
  const whole = singular(word);
  if (whole !== undefined) return [whole];
  if (word.length > MAX_GLUED) return [word];
  const best: (readonly string[] | undefined)[] = [[]];
  for (let end = 1; end <= word.length; end += 1) {
    for (let from = Math.max(0, end - 24); from < end; from += 1) {
      const [before, last] = [best[from], singular(word.slice(from, end))];
      if (before && last !== undefined && (best[end]?.length ?? Infinity) > before.length + 1) best[end] = [...before, last];
    }
  }
  return best[word.length] ?? [word];
}

/** The words of a name as it is written: cut at capitals and signs. */
export const wordsOf = (name: string): readonly string[] => name.slice(0, 200).normalize('NFKC').replace(/(\p{Ll}|\p{N})(\p{Lu})/gu, '$1 $2').replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, '$1 $2').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((word) => word !== '');
const known = (name: string, vocabulary: Vocabulary): readonly string[] => wordsOf(name).flatMap((word) => unglued(word.replace(/\d+$/, '') || word, vocabulary));

const tokensOf = (pointer: string): readonly string[] => pointer.split('/').slice(1).map((token) => token.replace(/~1/g, '/').replace(/~0/g, '~'));
/** The part of a pointer that is a name. */
export const nameAt = (pointer: string): string => tokensOf(pointer).filter((token) => token !== '*').at(-1) ?? '';

const isCustomer = (word: string, { customers }: Vocabulary): boolean => CUSTOMERS.has(word) || customers.has(word);
/** Whether the words name a customer: one of the words for one, and after it nothing but what it is found by. */
function saysCustomer(words: readonly string[], vocabulary: Vocabulary, by: 'any' | 'number' = 'any'): boolean {
  const finds = (word: string): boolean => IDENTIFIERS.has(word) || (by === 'any' && FINDS.has(word)) || isCustomer(word, vocabulary);
  return words.some((word, index) => isCustomer(word, vocabulary) && words.slice(index + 1).every(finds));
}

/** Whether a name by itself says who the customer is. Such an input is never asked for: anybody could name anybody. */
export const namesCustomer = (name: string, vocabulary: Vocabulary = NONE): boolean => saysCustomer(known(name, vocabulary), vocabulary);

type Input = Pick<ImportedField, 'name' | 'pointer'>;
type Where = Pick<ImportedOperation, 'name' | 'rest'>;

/** The written parts of a path before a place in it, back to the place before that; for a value that is not in the path, those at its end. */
function writtenBefore(path: string, place: string | undefined): readonly string[] {
  const segments = path.split('/').slice(1);
  const at = place === undefined ? segments.length : segments.findIndex((segment) => segment.includes(`{${place}}`));
  const before = segments.slice(0, at < 0 ? segments.length : at);
  return before.slice(before.findLastIndex((segment) => segment.includes('{')) + 1);
}

/** Whether an input says who the customer is, by its own name or by where it stands. */
export function namesCustomerIn(input: Input, operation: Where, vocabulary: Vocabulary): boolean {
  if (namesCustomer(input.name, vocabulary)) return true;
  const own = known(input.name, vocabulary);
  const [section = '', ...rest] = tokensOf(input.pointer);
  const inPath = operation.rest !== undefined && section === 'path';
  const parents = (operation.rest ? rest : [section, ...rest]).slice(0, -1).flatMap((token) => known(token, vocabulary));
  if (parents.length > 0) return saysCustomer([...parents, ...own], vocabulary, 'number');
  const before = operation.rest && section !== 'headers' ? writtenBefore(operation.rest.path, inPath ? rest[0] : undefined) : [];
  const last = known(before.at(-1) ?? '', vocabulary);
  // What stands right after `/customers/` is one of them, whatever its place is called.
  if (inPath && last.length > 0 && saysCustomer(last, vocabulary)) return true;
  if (saysCustomer([...before.flatMap((segment) => known(segment, vocabulary)), ...own], vocabulary, section === 'body' ? 'number' : 'any')) return true;
  return own.every((word) => IDENTIFIERS.has(word)) && saysCustomer([...known(operation.name, vocabulary), ...own], vocabulary, 'number');
}

const PERSONAL_NUMBERS: ReadonlySet<string> = new Set(['ID', 'ACCOUNT', 'CARD', 'PHONE', 'EMAIL']);
/** Whether a name is that of an account, a card, a document or a way to reach somebody: with it one person is found among all. */
export function findsPerson(name: string, vocabulary: Vocabulary = NONE): boolean {
  if (PERSONAL_NUMBERS.has(personalKindOfField(name) ?? '')) return true;
  const words = known(name, vocabulary);
  const starts = (word: string): boolean => NUMBERS.has(word) || SHORT_NUMBERS.has(word) || PARTIES.has(word) || vocabulary.numbers.has(word) || isCustomer(word, vocabulary);
  return words.some((word, index) => starts(word) && words.slice(index + 1).every((next) => IDENTIFIERS.has(next) || FINDS.has(next) || starts(next)));
}

/** A choice a document names may be read by a model and stands on a button, so it is a short word and no sentence: at most three parts, joined without a space. */
const VALUE = /^(?=.{1,32}$)[\p{L}\p{N}]+(?:[_.-][\p{L}\p{N}]+){0,2}$/u;
const MAX_VALUES = 50;
/** The choices a customer is given, or nothing where they are not plain words: the customer then writes the value. */
export const choicesOf = ({ values }: Pick<ImportedField, 'values'>): readonly string[] | undefined => (values && values.length <= MAX_VALUES && values.every((value) => VALUE.test(value)) ? values : undefined);

const squeezed = (name: string): string => wordsOf(name).join('');
const isHarmless = (name: string): boolean => HARMLESS.has(squeezed(name));

/** What an input could be used for by a customer who may write anything into it: to name a person, to name something, or neither. */
export function suspicionOf(input: Pick<ImportedField, 'name' | 'pointer' | 'type' | 'values'>, operation: Where, vocabulary: Vocabulary): 'person' | 'something' | undefined {
  if (namesCustomerIn(input, operation, vocabulary) || findsPerson(input.name, vocabulary)) return 'person';
  // A number may be somebody's. Choices bind the customer only where they are offered as choices.
  if (['boolean', 'date', 'datetime', 'amount'].includes(input.type) || (input.type === 'enum' && choicesOf(input) !== undefined) || isHarmless(input.name) || OWN_WORDS.has(squeezed(input.name))) return undefined;
  return 'something';
}

/** What opens a door. It is not asked for in a chat and not shown in one. */
export function isSecret(name: string): boolean {
  const words = known(name, NONE);
  const last = words.at(-1) ?? '';
  if (ABOUT_A_SECRET.has(last) && words.length > 1) return false;
  return personalKindOfField(name) === 'SECRET' || SECRETS.has(last) || words.some((word) => ALWAYS_SECRET.has(word)) || last === 'pin' || (words.includes('session') && OF_A_SESSION.has(last)) || (OPENERS.has(last) && words.slice(0, -1).some((word) => OPENS.has(word)));
}
const EMPTY_NAMES = listed('value id text data code link url key number');
/** The same for a place in an answer: `/reset/link` and `/token/value` are read together. */
export function isSecretAt(pointer: string): boolean {
  const [name = '', parent = ''] = tokensOf(pointer).filter((token) => token !== '*').reverse();
  return isSecret(name) || (parent !== '' && isSecret(`${parent} ${name}`)) || (isSecret(parent) && EMPTY_NAMES.has(squeezed(name)));
}
/** Whether a value may open something, as far as its name tells. */
export const mayOpen = (name: string): boolean => !isHarmless(name) && MAY_OPEN.has(known(name, NONE).at(-1) ?? '');

/** Whether a field is about a person. What is not known not to be, is: also a harmless name inside something that is not. */
export function isPersonal(pointer: string, vocabulary: Vocabulary = NONE): boolean {
  const tokens = tokensOf(pointer);
  if (!isHarmless(nameAt(pointer))) return true;
  const parents = tokens.filter((token) => token !== '*').slice(0, -1);
  return parents.some((parent) => namesCustomer(parent, vocabulary) || findsPerson(parent, vocabulary)) || tokens.slice(0, -1).some((token, index) => token !== '*' && tokens[index + 1] !== '*' && !WRAPPERS.has(squeezed(token)));
}

/** Whether a slot or a result may not be called so: every object has these, and a mapping refuses them. */
export const isReservedName = (name: string): boolean => ['constructor', 'prototype', '__proto__'].includes(name);
