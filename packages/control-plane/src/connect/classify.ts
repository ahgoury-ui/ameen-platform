/**
 * A first proposal for each field and operation somebody imports. It proposes and a person
 * decides: what is not known to be plain is called personal, what names a customer is bound to the
 * verified one, and nothing that changes something is called a low risk. Decision 0068.
 */
import type { ImportedField, ImportedOperation } from '@ameen/action-gateway';
import type { RiskTier } from '@ameen/kernel';
import type { Choice, InputChoice, ResultChoice } from './draft.js';
import { NONE, findsPerson, isPersonal, isReservedName, isSecretAt, mayOpen, nameAt, namesCustomerIn, suspicionOf, wordsOf, type Vocabulary } from './names.js';

const listed = (words: string): ReadonlySet<string> => new Set(words.split(' '));
/** Changes that take something away, move money or cannot be taken back. */
const GRAVE = listed('cancel delete remove close pay payment transfer refund charge purchase buy block terminate withdraw void reset revoke deactivate disable drop');
const SHOWN_AT_FIRST = 20;

const sentence = (words: readonly string[]): string => ((text) => text.charAt(0).toUpperCase() + text.slice(1))(words.join(' '));

/** A name for a slot or an action, of the letters those may have. */
function identifier(words: readonly string[], joined: 'camel' | 'under', instead: string): string {
  const clean = words.map((word) => word.replace(/[^a-z0-9]/g, '')).filter((word) => word !== '');
  const name = joined === 'camel' ? clean.map((word, index) => (index === 0 ? word : word.charAt(0).toUpperCase() + word.slice(1))).join('') : clean.join('_');
  return /^[a-z]/.test(name) && !isReservedName(name) ? name.slice(0, 40).replace(/_+$/, '') : instead;
}

function unique(name: string, taken: Set<string>): string {
  let found = name;
  for (let next = 2; taken.has(found); next += 1) found = `${name}${next}`;
  taken.add(found);
  return found;
}

/** The name an action's slot gives a customer who was verified. */
export const CUSTOMER_SLOT = 'customerId';

function inputOf(field: ImportedField, operation: ImportedOperation, vocabulary: Vocabulary, taken: Set<string>): InputChoice {
  if (namesCustomerIn(field, operation, vocabulary)) return { use: 'customer', name: CUSTOMER_SLOT, prompts: {} };
  const name = unique(identifier(wordsOf(field.name), 'camel', 'value'), taken);
  if (field.values?.length === 1 && field.required) return { use: 'fixed', name, prompts: {}, value: field.values[0] as string };
  return { use: field.required ? 'ask' : 'leave_out', name, prompts: { en: `What is the ${wordsOf(field.name).join(' ')}?`.slice(0, 300) } };
}

/** The inputs of an operation. Where nothing else says who the customer is, an account or a document that is asked for is taken for that. */
function inputsFor(operation: ImportedOperation, vocabulary: Vocabulary, taken: Set<string>): Record<string, InputChoice> {
  const found = operation.inputs.map((field) => [field, inputOf(field, operation, vocabulary, taken)] as const);
  const bound = found.some(([, { use }]) => use === 'customer');
  const instead = bound ? undefined : found.find(([field, { use }]) => use === 'ask' && suspicionOf(field, operation, vocabulary) === 'person')?.[0];
  return Object.fromEntries(found.map(([field, choice]) => [field.pointer, field === instead ? { use: 'customer', name: CUSTOMER_SLOT, prompts: {} } : choice]));
}

/** What the import makes of a field of an answer: what may open something stays out, what finds a person is masked, and everything that is not on the short list of the harmless is personal. */
export function proposedFor(pointer: string, vocabulary: Vocabulary = NONE): Pick<ResultChoice, 'use' | 'personal'> {
  const name = nameAt(pointer);
  const use = isSecretAt(pointer) || mayOpen(name) ? 'leave_out' : findsPerson(name, vocabulary) ? 'mask' : 'show';
  return { use, personal: isPersonal(pointer, vocabulary) };
}

function resultOf({ name, pointer }: Pick<ImportedField, 'name' | 'pointer'>, vocabulary: Vocabulary, taken: Set<string>, index: number): ResultChoice {
  const label = unique(/^\p{L}[\p{L}\p{N}_-]{0,59}$/u.test(name) && !['constructor', 'prototype'].includes(name) ? name : identifier(wordsOf(name), 'camel', 'value'), taken);
  const { use, personal } = proposedFor(pointer, vocabulary);
  return { use: index >= SHOWN_AT_FIRST ? 'leave_out' : use, personal, name: label };
}

/** Fields of one answer, each with a name of its own. */
export function resultsOf(fields: readonly Pick<ImportedField, 'name' | 'pointer'>[], have: Readonly<Record<string, ResultChoice>> = {}, vocabulary: Vocabulary = NONE): Record<string, ResultChoice> {
  const taken = new Set(Object.values(have).map(({ name }) => name));
  return { ...have, ...Object.fromEntries(fields.filter(({ pointer }) => !Object.hasOwn(have, pointer)).map((field, index) => [field.pointer, resultOf(field, vocabulary, taken, index)])) };
}

/** The least a change is worth. A person may say more, and the second person sees when somebody said less. */
export function riskOf({ name, access, notes, rest }: Pick<ImportedOperation, 'name' | 'access' | 'notes' | 'rest'>): RiskTier {
  if (access === 'read') return 'low';
  return rest?.method === 'DELETE' || notes.includes('server_says_destroys') || wordsOf(name).some((word) => GRAVE.has(word)) ? 'high' : 'medium';
}

/** What an operation becomes if nobody changes anything: not used, and called a change unless it plainly reads. */
export function proposalFor(operation: ImportedOperation, place: { readonly agent: string; readonly subAgent: string }, vocabulary: Vocabulary = NONE): Choice {
  const words = wordsOf(operation.name);
  const taken = new Set([CUSTOMER_SLOT, 'signals']);
  const title = sentence(words).slice(0, 120);
  return {
    use: false, reviewed: false, action: identifier(words, 'under', 'operation'), titles: { en: title }, access: operation.access === 'read' ? 'read' : 'write', risk: riskOf(operation), open: false, ...place,
    phrases: words.length > 1 ? [words.slice(0, 5).join(' ').replace(/[^\p{L}\p{N}' ]/gu, '').slice(0, 80)] : [],
    inputs: inputsFor(operation, vocabulary, taken), results: resultsOf(operation.outputs, {}, vocabulary),
  };
}
