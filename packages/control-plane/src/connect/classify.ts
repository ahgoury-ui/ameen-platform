/**
 * A first proposal for each field and operation somebody imports. It proposes and a person
 * decides: what is not known to be plain is called personal, what names a customer is bound to the
 * verified one, and nothing that changes something is called a low risk. Decision 0068.
 */
import type { ImportedField, ImportedOperation } from '@ameen/action-gateway';
import type { RiskTier } from '@ameen/kernel';
import { personalKindOfField } from '@ameen/model-gateway';
import type { Choice, InputChoice, ResultChoice } from './draft.js';

const listed = (words: string): ReadonlySet<string> => new Set(words.split(' '));
/** A field whose name ends with one of these says something about a thing and nothing about a person. */
const PLAIN = listed('status state count quantity qty total subtotal amount price cost fee tax currency date time at on created updated modified expected due delivered shipped type kind category size color colour weight unit units sku product item items version active enabled available open closed code reference result success message description title label stage step progress priority language locale url link rating score points percent percentage discount');
/** Whoever has one of these is a customer of the system, whatever the system calls them. */
const CUSTOMERS = listed('customer client user member guest subscriber consumer buyer shopper holder owner person behalf uid');
const IDENTIFIES = listed('id ids no num nr number ref reference code key uuid guid email mail phone mobile name login username handle of');
/** Changes that take something away, move money or cannot be taken back. */
const GRAVE = listed('cancel delete remove close pay payment transfer refund charge purchase buy block terminate withdraw void reset revoke deactivate disable drop');
const SECRETS = listed('token secret pwd passphrase credential credentials jwt apikey cookie');
const KEYS = listed('api access private secret signing encryption');
const SHOWN_AT_FIRST = 20;

export const wordsOf = (name: string): readonly string[] => name.slice(0, 200).replace(/(\p{Ll}|\p{N})(\p{Lu})/gu, '$1 $2').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((word) => word !== '');
const lastOf = (name: string): string => wordsOf(name).at(-1) ?? '';
const sentence = (words: readonly string[]): string => ((text) => text.charAt(0).toUpperCase() + text.slice(1))(words.join(' '));

/** Whether an input says who the customer is. Such an input is never asked for: anybody could name anybody. */
export function namesCustomer(name: string): boolean {
  const words = wordsOf(name);
  return words.some((word, index) => CUSTOMERS.has(word) && words.slice(index + 1).every((next) => IDENTIFIES.has(next) || CUSTOMERS.has(next)));
}

/** What opens a door. It is not asked for in a chat and not shown in one. */
export function isSecret(name: string): boolean {
  const words = wordsOf(name);
  return personalKindOfField(name) === 'SECRET' || SECRETS.has(words.at(-1) ?? '') || (words.at(-1) === 'key' && KEYS.has(words.at(-2) ?? ''));
}

/** Whether a field is about a person. What nobody knows is. */
export const isPersonal = (name: string): boolean => namesCustomer(name) || personalKindOfField(name) !== undefined || !PLAIN.has(lastOf(name));

/** A name for a slot or an action, of the letters those may have. */
function identifier(words: readonly string[], joined: 'camel' | 'under', instead: string): string {
  const clean = words.map((word) => word.replace(/[^a-z0-9]/g, '')).filter((word) => word !== '');
  const name = joined === 'camel' ? clean.map((word, index) => (index === 0 ? word : word.charAt(0).toUpperCase() + word.slice(1))).join('') : clean.join('_');
  return /^[a-z]/.test(name) ? name.slice(0, 40).replace(/_+$/, '') : instead;
}

function unique(name: string, taken: Set<string>): string {
  let found = name;
  for (let next = 2; taken.has(found); next += 1) found = `${name}${next}`;
  taken.add(found);
  return found;
}

/** The name an action's slot gives a customer who was verified. */
export const CUSTOMER_SLOT = 'customerId';

function inputOf(field: ImportedField, taken: Set<string>): InputChoice {
  if (namesCustomer(field.name)) return { use: 'customer', name: CUSTOMER_SLOT, prompts: {} };
  const name = unique(identifier(wordsOf(field.name), 'camel', 'value'), taken);
  if (field.values?.length === 1 && field.required) return { use: 'fixed', name, prompts: {}, value: field.values[0] as string };
  return { use: field.required ? 'ask' : 'leave_out', name, prompts: { en: `What is the ${wordsOf(field.name).join(' ')}?`.slice(0, 300) } };
}

/** What a result field is at first: identifiers are masked, secrets left out, everything else shown and marked. */
function resultOf({ name }: Pick<ImportedField, 'name'>, taken: Set<string>, index: number): ResultChoice {
  const kind = personalKindOfField(name);
  const label = unique(/^\p{L}[\p{L}\p{N}_-]{0,59}$/u.test(name) && !['constructor', 'prototype'].includes(name) ? name : identifier(wordsOf(name), 'camel', 'value'), taken);
  const use = isSecret(name) || index >= SHOWN_AT_FIRST ? 'leave_out' : ['ID', 'ACCOUNT', 'CARD', 'PHONE', 'EMAIL'].includes(kind ?? '') ? 'mask' : 'show';
  return { use, personal: isPersonal(name), name: label };
}

/** Fields of one answer, each with a name of its own. */
export function resultsOf(fields: readonly Pick<ImportedField, 'name' | 'pointer'>[], have: Readonly<Record<string, ResultChoice>> = {}): Record<string, ResultChoice> {
  const taken = new Set(Object.values(have).map(({ name }) => name));
  return { ...have, ...Object.fromEntries(fields.filter(({ pointer }) => !Object.hasOwn(have, pointer)).map((field, index) => [field.pointer, resultOf(field, taken, index)])) };
}

/** The least a change is worth. A person may say more, and the second person sees when somebody said less. */
export function riskOf({ name, access, notes, rest }: Pick<ImportedOperation, 'name' | 'access' | 'notes' | 'rest'>): RiskTier {
  if (access === 'read') return 'low';
  return rest?.method === 'DELETE' || notes.includes('server_says_destroys') || wordsOf(name).some((word) => GRAVE.has(word)) ? 'high' : 'medium';
}

/** What an operation becomes if nobody changes anything: not used, and called a change unless it plainly reads. */
export function proposalFor(operation: ImportedOperation, place: { readonly agent: string; readonly subAgent: string }): Choice {
  const words = wordsOf(operation.name);
  const taken = new Set([CUSTOMER_SLOT, 'signals']);
  const title = sentence(words).slice(0, 120);
  return {
    use: false, reviewed: false, action: identifier(words, 'under', 'operation'), titles: { en: title }, access: operation.access === 'read' ? 'read' : 'write', risk: riskOf(operation), open: false, ...place,
    phrases: words.length > 1 ? [words.slice(0, 5).join(' ').replace(/[^\p{L}\p{N}' ]/gu, '').slice(0, 80)] : [],
    inputs: Object.fromEntries(operation.inputs.map((field) => [field.pointer, inputOf(field, taken)])), results: resultsOf(operation.outputs),
  };
}
