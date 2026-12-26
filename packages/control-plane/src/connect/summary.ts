/**
 * What a draft would do, for the two people who answer for it: the system and its credential
 * first, then for each action what it does, whose data it touches, what a customer is asked and
 * shown, and every place where a person went against what the import proposed. Codes, names and
 * the tenant's own words; the console puts them into sentences. Decision 0069.
 */
import type { ImportedOperation } from '@ameen/action-gateway';
import type { ActionBinding, JsonObject } from '@ameen/kernel';
import type { LoadedPack } from '@ameen/packs';
import { speaksOfPerson } from '../claims.js';
import { listOf } from '../bundle/part.js';
import { proposedFor, riskOf } from './classify.js';
import { RISKS, choiceOf, inForce, type Compiled, type CompiledAction, type State } from './compile.js';
import { plain, type Choice, type Draft } from './draft.js';
import { choicesOf, namesCustomerIn, suspicionOf, vocabularyOf, type Vocabulary } from './names.js';
import { placeChanges } from './place.js';
import type { Move } from './routing.js';

/** Where a person decided otherwise than the import proposed, or where only a person can know that it is right. */
export interface Departure {
  readonly code: string;
  readonly field?: string;
}

function ofInputs(operation: ImportedOperation, choice: Choice, vocabulary: Vocabulary): readonly Departure[] {
  return operation.inputs.flatMap((field): Departure[] => {
    const use = Object.hasOwn(choice.inputs, field.pointer) ? choice.inputs[field.pointer]?.use : undefined;
    const suspicion = suspicionOf(field, operation, vocabulary);
    if (use === 'ask' && suspicion !== undefined) return [{ code: suspicion === 'person' ? 'asked_for_a_person' : 'asked_for_a_reference', field: field.pointer }];
    // Whoever is signed in is put where nothing says that a customer belongs.
    if (use === 'customer' && !namesCustomerIn(field, operation, vocabulary)) return [{ code: 'customer_put_here', field: field.pointer }];
    return use === 'leave_out' && suspicion === 'person' ? [{ code: 'person_left_out', field: field.pointer }] : [];
  });
}

function ofResults({ results }: Choice, vocabulary: Vocabulary): readonly Departure[] {
  return Object.entries(results).filter(([, { use }]) => use !== 'leave_out').flatMap(([field, { use, personal }]): Departure[] => {
    const proposed = proposedFor(field, vocabulary);
    return [
      ...(proposed.use === 'leave_out' ? [{ code: 'shown_may_open', field }] : proposed.use === 'mask' && use === 'show' ? [{ code: 'shown_unmasked', field }] : []),
      ...(proposed.personal && !personal ? [{ code: 'called_plain', field }] : []),
    ];
  });
}

export function departures(operation: ImportedOperation, choice: Choice, vocabulary?: Vocabulary): readonly Departure[] {
  const words = vocabulary ?? { customers: new Set<string>(), numbers: new Set<string>() };
  return [
    ...(operation.access !== 'read' && choice.access === 'read' ? [{ code: 'called_a_read' }] : []),
    ...(choice.access === 'write' && RISKS.indexOf(choice.risk) < RISKS.indexOf(riskOf({ ...operation, access: 'write' })) ? [{ code: 'lower_risk' }] : []),
    ...(choice.access === 'write' && operation.idempotency === undefined ? [{ code: 'no_idempotency_key' }] : []),
    ...(choice.open ? [{ code: 'for_anybody' }] : []),
    ...ofInputs(operation, choice, words), ...ofResults(choice, words),
  ];
}

/** One action, whole: what a customer would live through, and what of it is not as it was proposed. */
function actionSummary(operation: ImportedOperation, choice: Choice, { id, definition }: CompiledAction, state: State, pack: LoadedPack): JsonObject {
  const inputs = operation.inputs.flatMap((field) => (Object.hasOwn(choice.inputs, field.pointer) ? [[field, choice.inputs[field.pointer] as Choice['inputs'][string]] as const] : []));
  const vocabulary = vocabularyOf(pack);
  const of = (use: string) => inputs.filter(([, one]) => one.use === use);
  const bound = of('customer').length > 0;
  // One that is signed in and may still name somebody else is not merely signed in.
  const mayName = of('ask').some(([field]) => suspicionOf(field, operation, vocabulary) === 'person');
  return plain({
    action: id, operation: operation.name, title: choice.titles, isNew: !listOf(state.bindings).some((item) => (item['value'] as unknown as ActionBinding).actionId === id),
    does: choice.access, riskTier: choice.risk, confirmation: definition.confirmation, calls: operation.rest ? `${operation.rest.method} ${operation.rest.path}` : `tool ${operation.name}`,
    agent: `${choice.agent}/${choice.subAgent}`, phrases: choice.phrases,
    customerFrom: bound ? (mayName ? 'sign-in-and-asked' : 'sign-in') : mayName ? 'asked' : 'nobody', customerIn: of('customer').map(([{ pointer }]) => pointer),
    asksFor: of('ask').map(([field, { name, prompts }]) => ({ field: field.pointer, name, question: prompts, ...(choicesOf(field) ? { values: choicesOf(field) } : {}), ...((suspicion) => (suspicion === undefined ? {} : { couldName: suspicion }))(suspicionOf(field, operation, vocabulary)) })),
    always: of('fixed').map(([{ pointer }, { value }]) => ({ field: pointer, value })), notSent: of('leave_out').map(([{ pointer }]) => pointer),
    shows: Object.entries(choice.results).filter(([, { use }]) => use !== 'leave_out').map(([from, { name, use, personal }]) => ({ from, as: name, masked: use === 'mask', personal })),
    notShown: Object.entries(choice.results).filter(([, { use }]) => use === 'leave_out').map(([from]) => from),
    departures: departures(operation, choice, vocabulary), described: { title: operation.title, description: operation.description, notes: operation.notes },
  }) as JsonObject;
}

export interface SummaryInput {
  readonly draft: Draft;
  readonly compiled: Compiled;
  readonly state: State;
  readonly pack: LoadedPack;
  /** Requests the pack answers today that would go elsewhere. */
  readonly moves: readonly Move[];
}

/** What is left as it is on a connection that is in force: the names of its settings, and its operations that the draft does not touch. */
function systemOf({ draft, compiled: { connector }, state }: SummaryInput): JsonObject | null {
  const { connection } = draft;
  if (!connector || !connection) return null;
  const now = inForce(state, connector.id);
  const { auth, operations: _operations, tools: _tools, ...others } = connector.settings as JsonObject;
  const sentAs = (auth as JsonObject | undefined)?.['scheme'] === 'header' ? ((auth as JsonObject)['header'] ?? null) : connector.credentialRef === undefined ? null : 'bearer';
  return plain({
    id: connector.id, name: connector.displayName, kind: connector.kind, address: connector.location, region: connector.region, credential: connector.credentialRef ?? null, sentAs,
    readOnly: connector.readOnly, isNew: now === undefined, changes: placeChanges(now, connector, connection.kind), ...(now === undefined ? {} : { alsoSet: others }),
  }) as JsonObject;
}

export function summaryOf(input: SummaryInput): JsonObject {
  const { draft, compiled, state, pack, moves } = input;
  const operations = new Map((draft.source?.operations ?? []).map((operation) => [operation.name, operation]));
  const { locales } = pack.content.manifest;
  const web = (state.channel as { readonly web?: JsonObject } | null)?.web;
  return plain({
    title: draft.title, preparedBy: draft.updatedBy, describedBy: draft.source?.title ?? '', system: systemOf(input),
    actions: compiled.actions.flatMap((action) => {
      const [operation, choice] = [operations.get(action.operation), choiceOf(draft, action.operation)];
      return operation && choice ? [actionSummary(operation, choice, action, state, pack)] : [];
    }),
    assistant: {
      brand: draft.brand && ((color) => ({ name: draft.brand?.name ?? '', ...(color === undefined ? {} : { color }) }))(draft.brand.color ?? (web?.['brand'] as JsonObject | undefined)?.['color']), brandNow: web?.['brand'] ?? null, notices: Object.entries(draft.notices).filter(([locale]) => locales.includes(locale)).map(([locale, text]) => ({ locale, text })),
      speaksOfPerson: [...(draft.brand ? [draft.brand.name] : []), ...Object.entries(draft.notices).filter(([locale]) => locales.includes(locale)).map(([, text]) => text)].filter(speaksOfPerson),
      alwaysSaid: pack.content.manifest.disclosures.map(({ locale, text }) => ({ locale, text })),
    },
    rules: { firstOfTenant: state.policies === null, kept: compiled.rulesKept, changes: compiled.ruleChanges }, moves,
  }) as JsonObject;
}
