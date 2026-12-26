/** Where drafts are kept: in the tenant's own store, each with a version, so that two people who work on one see each other's changes. */
import type { Explorer, ImportedOperation } from '@ameen/action-gateway';
import { readOpenApi } from '@ameen/action-gateway';
import { ErrorCodes, PlatformError, canonicalJson, createIdGenerator, isoTimestamp, type JsonObject, type Principal, type TenantScope } from '@ameen/kernel';
import type { LoadedPack } from '@ameen/packs';
import { actorOf, type ControlPlaneDeps } from '../deps.js';
import { invalid } from '../input.js';
import { digestText } from '../kinds.js';
import { proposalFor } from './classify.js';
import { choiceOf } from './compile.js';
import { vocabularyOf } from './names.js';
import { connectorOf } from './place.js';
import { explained } from './explain.js';
import { plain, readContent, type Choice, type Draft, type Source } from './draft.js';

export const DRAFTS = 'connect.drafts';
/** The longest a draft may be. One document of the store may have up to 4 MiB. */
const MAX_CHARS = 1_500_000;
const MAX_DRAFTS = 50;

export interface Kept {
  readonly draft: Draft;
  readonly version: number;
}
export type ToImport = { readonly document: string } | { readonly url: string } | 'tools';

export interface Drafts {
  list(scope: TenantScope): Promise<readonly JsonObject[]>;
  get(scope: TenantScope, id: string): Promise<Kept>;
  create(scope: TenantScope, by: Principal, title: string, pack: LoadedPack): Promise<Kept>;
  save(scope: TenantScope, by: Principal, id: string, version: number, content: JsonObject): Promise<Kept>;
  /** Reads what describes the system, and proposes what each operation could become. */
  read(scope: TenantScope, by: Principal, id: string, version: number, from: ToImport, pack: LoadedPack): Promise<Kept>;
  remove(scope: TenantScope, by: Principal, id: string, version: number): Promise<void>;
}

const gone = (): PlatformError => new PlatformError(ErrorCodes.NOT_FOUND, 'control plane: there is no such draft');

/** The first agent of the pack that may change something, else the first. */
function placeIn(pack: LoadedPack): { readonly agent: string; readonly subAgent: string } {
  const agent = pack.content.agents.find(({ ceiling }) => ceiling === 'L3') ?? pack.content.agents[0];
  return { agent: agent?.id ?? '', subAgent: agent?.subAgents[0]?.id ?? '' };
}

/** What a person decided stays, but for an operation that is not what they looked at. */
function choicesFor(draft: Draft, operations: readonly ImportedOperation[], pack: LoadedPack): Record<string, Choice> {
  const before = new Map((draft.source?.operations ?? []).map((operation) => [operation.name, canonicalJson(operation)]));
  return Object.fromEntries(operations.map((operation) => {
    const [known, proposal] = [choiceOf(draft, operation.name), proposalFor(operation, placeIn(pack), vocabularyOf(pack))];
    if (!known) return [operation.name, proposal];
    if (before.get(operation.name) === canonicalJson(operation)) return [operation.name, known];
    return [operation.name, { ...known, reviewed: false, inputs: { ...proposal.inputs, ...Object.fromEntries(Object.entries(known.inputs).filter(([pointer]) => Object.hasOwn(proposal.inputs, pointer))) }, results: { ...proposal.results, ...known.results } }];
  }));
}

async function sourceOf(explore: Explorer, scope: TenantScope, draft: Draft, from: ToImport, at: string): Promise<Source> {
  if (from === 'tools') {
    if (!draft.connection || draft.connection.kind !== 'mcp') throw invalid('the draft names no tool server');
    const { operations, skipped } = await explained(explore.tools(scope, connectorOf(draft.connection, [], undefined)));
    return { kind: 'tools', title: draft.connection.displayName, at, servers: [], operations, skipped };
  }
  const { title, servers, operations, skipped } = readOpenApi('url' in from ? await explained(explore.document(scope, from.url)) : from.document);
  return { kind: 'openapi', title, at, servers, operations, skipped };
}

export function createDrafts(deps: ControlPlaneDeps): Drafts {
  const { storage: { documents }, trust, clock, gateway } = deps;
  const ids = createIdGenerator({ clock });
  const now = (): string => isoTimestamp(clock);
  const note = (scope: TenantScope, by: Principal, type: string, id: string, data: JsonObject): Promise<unknown> => trust.ledger.append(scope, { type: `connect.draft.${type}`, actor: actorOf(by), subject: `draft:${id}`, data, occurredAt: isoTimestamp(clock) });
  const get = async (scope: TenantScope, id: string): Promise<Kept> => {
    const found = await documents.get<JsonObject>(scope, DRAFTS, id);
    if (!found) throw gone();
    return { draft: found.value as unknown as Draft, version: found.version };
  };
  const put = async (scope: TenantScope, by: Principal, draft: Draft, version: number): Promise<Kept> => {
    const next = plain({ ...draft, updatedBy: by.id, updatedAt: now() }) as JsonObject;
    if (JSON.stringify(next).length > MAX_CHARS) throw invalid('the draft is too large: import a smaller description');
    const kept = await documents.put(scope, DRAFTS, draft.id, next, { ifVersion: version });
    return { draft: next as unknown as Draft, version: kept.version };
  };
  const over = async (scope: TenantScope, id: string, version: number): Promise<Draft> => {
    const kept = await get(scope, id);
    if (kept.version !== version) throw new PlatformError(ErrorCodes.CONFLICT, 'control plane: the draft was changed since it was looked at');
    return kept.draft;
  };
  const all = async (scope: TenantScope) => (await documents.query<JsonObject>(scope, DRAFTS, { limit: MAX_DRAFTS })).items;
  return Object.freeze({
    get,
    list: async (scope) => (await all(scope)).map(({ value, version }) => ({ id: value['id'] ?? '', title: value['title'] ?? '', pack: value['pack'] ?? '', updatedBy: value['updatedBy'] ?? '', updatedAt: value['updatedAt'] ?? '', version })),
    async create(scope, by, title, pack) {
      if ((await all(scope)).length >= MAX_DRAFTS) throw invalid(`a tenant can have ${MAX_DRAFTS} drafts; remove one that is not needed`);
      const id = ids.next('drf');
      await note(scope, by, 'created', id, { title, pack: pack.id });
      return put(scope, by, { id, title, pack: pack.id, brand: null, notices: {}, connection: null, choices: {}, source: null, createdBy: by.id, createdAt: now(), updatedBy: by.id, updatedAt: now() }, 0);
    },
    async save(scope, by, id, version, content) {
      const draft = await over(scope, id, version);
      const next = readContent(content);
      if (next.pack !== draft.pack) throw invalid('the pack of a draft stays; begin another one for another pack');
      return put(scope, by, { ...draft, ...next }, version);
    },
    async read(scope, by, id, version, from, pack) {
      const draft = await over(scope, id, version);
      const source = await sourceOf(gateway.explore, scope, draft, from, now());
      await note(scope, by, 'described', id, { kind: source.kind, operations: source.operations.length, skipped: source.skipped.length, digest: digestText(deps, plain(source.operations)) });
      return put(scope, by, { ...draft, source, choices: choicesFor(draft, source.operations, pack) }, version);
    },
    async remove(scope, by, id, version) {
      await over(scope, id, version);
      await note(scope, by, 'removed', id, {});
      if (!(await documents.delete(scope, DRAFTS, id, { ifVersion: version }))) throw gone();
    },
  } satisfies Drafts);
}
