/** A pack, an operation and a draft for the tests of the wizard, each as small as it can be. */
import { readOpenApi, type ImportedOperation } from '@ameen/action-gateway';
import type { LoadedPack } from '@ameen/packs';
import { proposalFor } from '../src/connect/classify.js';
import { compileDraft, type Compiled, type State } from '../src/connect/compile.js';
import type { Choice, Draft } from '../src/connect/draft.js';
import { vocabularyOf } from '../src/connect/names.js';

export const packWith = (more: { readonly fieldWords?: object; readonly requests?: readonly string[] } = {}): LoadedPack => ({
  id: 'generic', version: '1.0.0', hooks: new Map(),
  content: {
    manifest: { displayName: 'Shop', locales: ['en', 'ar'], defaultLocale: 'en', disclosures: [{ version: '1', locale: 'en', text: 'You are talking to an automated assistant.', show: 'conversation_start' }], ...(more.fieldWords ? { fieldWords: more.fieldWords } : {}) },
    rules: { version: 'pack-1', default: 'deny', rules: [{ id: 'base', when: { field: 'action.id', op: 'eq', value: 'x' }, effect: 'allow' }] },
    agents: [{ id: 'acts', displayName: 'Acts', ceiling: 'L3', subAgents: [{ id: 'b', displayName: 'B' }] }],
    evals: [{ kind: 'routing', cases: (more.requests ?? []).map((query, index) => ({ id: String(index), query })) }],
  },
} as unknown as LoadedPack);

export const EMPTY: State = { connectors: [], policies: null, bindings: [], channel: { web: { origins: [], limits: {} } }, overlays: [] };
export const PLACE = { agent: 'acts', subAgent: 'b' };

export interface Shape {
  readonly name?: string;
  readonly method?: 'get' | 'post';
  readonly path?: string;
  readonly query?: Readonly<Record<string, object>>;
  readonly body?: Readonly<Record<string, object>>;
  readonly answer?: Readonly<Record<string, object>>;
}

/** One operation, read from a document as a tenant would hand it in. Every input is required. */
export function operationOf({ name = 'lookUp', method = 'get', path = '/things', query = {}, body, answer = { status: { type: 'string' } } }: Shape): ImportedOperation {
  const inPath = [...path.matchAll(/\{([^}]+)\}/g)].map(([, at]) => ({ name: at, in: 'path', required: true, schema: { type: 'string' } }));
  const { operations } = readOpenApi(JSON.stringify({
    openapi: '3.0.3', info: { title: 'x', version: '1' },
    paths: { [path]: { [method]: {
      operationId: name, parameters: [...inPath, ...Object.entries(query).map(([at, schema]) => ({ name: at, in: 'query', required: true, schema }))],
      ...(body ? { requestBody: { content: { 'application/json': { schema: { type: 'object', required: Object.keys(body), properties: body } } } } } : {}),
      responses: { 200: { description: 'x', content: { 'application/json': { schema: { type: 'object', properties: answer } } } } },
    } } },
  }));
  return operations[0] as ImportedOperation;
}

export type Loose = { -readonly [K in keyof Choice]: any };
export function settled(operation: ImportedOperation, pack: LoadedPack, change: (choice: Loose) => void = () => undefined): Choice {
  const choice = structuredClone(proposalFor(operation, PLACE, vocabularyOf(pack))) as Loose;
  Object.assign(choice, { use: true, reviewed: true, phrases: ['look up my thing'] });
  change(choice);
  return choice as Choice;
}

export const draftOf = (operations: readonly ImportedOperation[], choices: Draft['choices'], more: Partial<Draft> = {}): Draft => ({
  id: 'drf_1', title: 'Things', pack: 'generic', brand: null, notices: {}, connection: { id: 'things', kind: 'rest', displayName: 'Things', region: 'local', location: 'https://things.example', credentialRef: 'env:THINGS_KEY', auth: { scheme: 'header', header: 'x-things-key' } } as Draft['connection'], choices,
  source: { kind: 'openapi', title: 'Things', at: '', servers: [], operations, skipped: [] }, createdBy: 'a', createdAt: '', updatedBy: 'a', updatedAt: '', ...more,
});
export const compiled = (draft: Draft, pack: LoadedPack, state: State = EMPTY, packs = 1): Compiled => compileDraft({ draft, pack, packs, state, versionOf: (value) => String(JSON.stringify(value).length) });
export const codesOf = (one: Compiled): readonly string[] => one.problems.map(({ code }) => code);
