/** What the wizard that connects a system works with: a draft as the API gives it, and what a person changes in it. Nothing here decides anything; the API says what is still open. */
import type { Json, Row } from './definition.js';
import type { Summary } from './summary.js';
import type { TextKey } from './texts/en.js';

export type Texted = Readonly<Record<string, string>>;
export interface InputChoice {
  readonly use: 'ask' | 'customer' | 'fixed' | 'leave_out';
  readonly name: string;
  readonly prompts: Texted;
  readonly value?: string | number | boolean;
}
export interface ResultChoice {
  readonly use: 'show' | 'mask' | 'leave_out';
  readonly personal: boolean;
  readonly name: string;
}
export interface Choice {
  readonly use: boolean;
  readonly reviewed: boolean;
  readonly action: string;
  readonly titles: Texted;
  readonly access: 'read' | 'write';
  readonly risk: string;
  readonly open: boolean;
  readonly agent: string;
  readonly subAgent: string;
  readonly phrases: readonly string[];
  readonly inputs: Readonly<Record<string, InputChoice>>;
  readonly results: Readonly<Record<string, ResultChoice>>;
}
export interface Connection {
  readonly id: string;
  readonly kind: 'rest' | 'mcp';
  readonly displayName: string;
  readonly region: string;
  readonly location: string;
  readonly credentialRef?: string;
  readonly auth?: { readonly scheme: 'bearer' | 'header'; readonly header?: string };
}
export interface Content {
  readonly title: string;
  readonly pack: string;
  readonly brand: { readonly name: string; readonly color?: string } | null;
  readonly notices: Texted;
  readonly connection: Connection | null;
  readonly choices: Readonly<Record<string, Choice>>;
}
export interface FoundField {
  readonly pointer: string;
  readonly name: string;
  readonly type: string;
  readonly required: boolean;
  readonly description: string;
  readonly values?: readonly string[];
}
export interface Operation {
  readonly name: string;
  readonly access: 'read' | 'write' | 'unclear';
  readonly notes: readonly string[];
  readonly title: string;
  readonly description: string;
  readonly inputs: readonly FoundField[];
  readonly outputs: readonly FoundField[];
  readonly leftOut: readonly { readonly pointer: string; readonly reason: string; readonly required: boolean }[];
  readonly rest?: { readonly method: string; readonly path: string };
}
export interface Draft extends Content {
  readonly id: string;
  readonly source: { readonly kind: string; readonly title: string; readonly at: string; readonly servers: readonly string[]; readonly operations: readonly Operation[]; readonly skipped: readonly { readonly name: string; readonly reason: string }[] } | null;
  readonly updatedBy: string;
  readonly updatedAt: string;
}
export interface Open {
  readonly code: string;
  readonly operation?: string;
  readonly field?: string;
}
/** A draft with what the API says of it. */
export interface Looked {
  readonly draft: Draft;
  readonly version: number;
  readonly problems: readonly Open[];
  readonly connectionApproved: boolean;
  /** What it would do as it is now. */
  readonly summary?: Summary;
}
export interface PackView {
  readonly id: string;
  readonly name: Texted;
  readonly locales: readonly string[];
  readonly defaultLocale: string;
  readonly notices: readonly { readonly locale: string; readonly text: string }[];
  readonly agents: readonly { readonly id: string; readonly name: Texted; readonly changes: boolean; readonly subAgents: readonly { readonly id: string; readonly name: Texted }[] }[];
}

export const contentOf = ({ title, pack, brand, notices, connection, choices }: Content): Content => ({ title, pack, brand, notices, connection, choices });
export const asJson = (value: unknown): Json => JSON.parse(JSON.stringify(value)) as Json;
export const lookedOf = (answer: Json): Looked => answer as unknown as Looked;
export const packsOf = (answer: Json): readonly PackView[] => ((answer as Row)['packs'] ?? []) as unknown as readonly PackView[];
/** The choice for an operation or a field. Its name is somebody else's word, and may be one that every object has. */
export const under = <T>(choices: Readonly<Record<string, T>>, name: string): T | undefined => (Object.hasOwn(choices, name) ? choices[name] : undefined);
export const nameIn = (texts: Texted, locale: string): string => texts[locale] ?? texts['en'] ?? Object.values(texts)[0] ?? '';

export const STEPS = ['assistant', 'connection', 'operations', 'trial', 'approval'] as const;
export type Step = (typeof STEPS)[number];

const OF_CONNECTION: ReadonlySet<string> = new Set(['connection_missing', 'connection_differs', 'connection_disabled', 'connection_read_only', 'connection_refused']);
const OF_ASSISTANT: ReadonlySet<string> = new Set(['brand_unusable', 'says_human']);
/** Where a person settles it. */
export const stepFor = ({ code }: Open): Step => (OF_ASSISTANT.has(code) ? 'assistant' : OF_CONNECTION.has(code) ? 'connection' : 'operations');

/** The step somebody goes on with: the first with something open in it. */
export function stepToStart({ draft, problems }: Looked): Step {
  if (draft.connection === null) return draft.brand === null && Object.keys(draft.notices).length === 0 ? 'assistant' : 'connection';
  if (draft.source === null) return 'connection';
  const open = problems.map(stepFor);
  return STEPS.find((step) => open.includes(step)) ?? 'trial';
}

/** The word for a code, or the code itself when a newer server has one this console does not know. */
export const wordFor = (texts: Readonly<Record<string, string>>, group: 'p' | 'n' | 'k' | 'r' | 'd', code: string): string => {
  const key = `${group}.${code}`;
  return Object.hasOwn(texts, key) ? (texts[key] as string) : code;
};

/** Another choice for one operation. Whoever changes what it does has to look at it again. */
export function changed(content: Content, operation: string, change: Partial<Choice>): Content {
  const now = under(content.choices, operation);
  if (!now) return content;
  const looked = Object.hasOwn(change, 'reviewed') || Object.keys(change).every((name) => name === 'use');
  return { ...content, choices: { ...content.choices, [operation]: { ...now, ...change, ...(looked ? {} : { reviewed: false }) } } };
}

export const withText = (texts: Texted, locale: string, text: string): Texted => (text === '' ? Object.fromEntries(Object.entries(texts).filter(([name]) => name !== locale)) : { ...texts, [locale]: text });

/** A connection as somebody types it. What is empty is not there. */
export function connectionWith(now: Connection | null, change: { readonly [K in keyof Connection]?: Connection[K] | undefined }): Connection {
  const next = { id: '', kind: 'rest', displayName: '', region: 'local', location: '', ...now, ...change } as Connection;
  const { credentialRef, auth, ...rest } = next;
  const secret = credentialRef === undefined || credentialRef.trim() === '' ? undefined : credentialRef;
  return { ...rest, ...(secret === undefined ? {} : { credentialRef: secret, ...(auth === undefined ? {} : { auth }) }) };
}

const tokensOf = (pointer: string): readonly string[] => pointer.split('/').slice(1);
export interface Line {
  readonly name: string;
  readonly from: string;
  readonly masked: boolean;
  readonly list: boolean;
}
/** What a customer would be shown of one answer, by name: changes with every press, before anything is sent. */
export const linesOf = ({ results }: Choice): readonly Line[] => Object.entries(results).filter(([, { use }]) => use !== 'leave_out').map(([from, { name, use }]) => ({ name, from, masked: use === 'mask', list: tokensOf(from).includes('*') }));

/** What the assistant asks for, in the order it asks. */
export const questionsOf = (operation: Operation, choice: Choice, locale: string): readonly { readonly name: string; readonly prompt: string }[] =>
  operation.inputs.flatMap(({ pointer }) => ((input) => (input?.use === 'ask' ? [{ name: input.name, prompt: input.prompts[locale] ?? '' }] : []))(choice.inputs[pointer]));

/** What was typed for a trial, as the kind the field is of. */
export function argumentsOf(operation: Operation, choice: Choice, typed: Texted): Row {
  return Object.fromEntries(operation.inputs.flatMap(({ pointer, type }): (readonly [string, Json])[] => {
    const input = choice.inputs[pointer];
    const text = input?.use === 'ask' ? (typed[input.name] ?? '').trim() : '';
    if (!input || text === '') return [];
    return [[input.name, type === 'boolean' ? text === 'true' : ['integer', 'number'].includes(type) && Number.isFinite(Number(text)) ? Number(text) : text]];
  }));
}

export type Turn = { readonly text: string } | { readonly confirm: boolean };
export interface Reply {
  readonly text: string;
  readonly asksToConfirm: boolean;
  readonly ran: readonly { readonly system: string; readonly sent: Row }[];
}
/** What may be written next: a question that stands wants a yes, a no, or other words. */
export const waitsForYes = (replies: readonly Reply[]): boolean => replies.at(-1)?.asksToConfirm === true;

/** Those that are ready to be looked at first, then by name. */
export const inOrder = (operations: readonly Operation[], choices: Content['choices']): readonly Operation[] => [...operations].sort((a, b) => Number(under(choices, b.name)?.use ?? false) - Number(under(choices, a.name)?.use ?? false) || (a.name < b.name ? -1 : 1));

export const STEP_TITLES: Readonly<Record<Step, TextKey>> = { assistant: 'c.assistant', connection: 'c.connection', operations: 'c.operations', trial: 'c.trial', approval: 'c.approval' };
