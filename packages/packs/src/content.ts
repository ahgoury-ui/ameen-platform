/** From the files of a pack to its content: every file has a place and a schema, and nothing else is taken. */
import type { JsonObject, JsonValue } from './kernel.js';
import { parseCases, parseDocuments, type EvalSet } from './evals.js';
import { SIGNATURE_FILE, type PackFiles } from './files.js';
import {
  actionsFile, agentFile, connectionFile, fixturesFile, manifestFile, routingFile, workflowFile,
  type ActionDoc, type AgentDoc, type ConnectionDoc, type FixtureDoc, type Manifest, type RoutingRule, type WorkflowDoc,
} from './format.js';
import { Issues, json, jsonObject, type Infer, type Schema } from './schema.js';

/** Everything a pack says, as written. The engine reads it through a `LoadedPack` or a tenant's registry. */
export interface PackContent {
  readonly manifest: Manifest;
  readonly agents: readonly AgentDoc[];
  readonly actions: readonly ActionDoc[];
  readonly routing: readonly RoutingRule[];
  readonly workflows: readonly WorkflowDoc[];
  /** A rule set in the format of the policy module, which checks it when a tenant stores it. */
  readonly rules?: JsonObject;
  readonly connections: readonly ConnectionDoc[];
  readonly fixtures: Readonly<Record<string, FixtureDoc>>;
  /** Tables for the pack's hooks, by file name. */
  readonly tables: Readonly<Record<string, JsonValue>>;
  readonly evals: readonly EvalSet[];
}

const IGNORED = /^(README\.md|hooks\/.+\.ts|tests\/.+\.ts)$/;
const PLACES = /^(agents|actions|fixtures|workflows|connections|data)\/([a-z0-9][a-z0-9-]*)\.json$/;

class Reader {
  readonly #files: PackFiles;
  readonly #issues: Issues;
  readonly #used = new Set<string>([SIGNATURE_FILE]);

  constructor(files: PackFiles, issues: Issues) {
    this.#files = files;
    this.#issues = issues;
  }

  one<S extends Schema<unknown>>(path: string, schema: S): Infer<S> | undefined {
    this.#used.add(path);
    const text = this.#files.get(path);
    if (text === undefined) return undefined;
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      this.#issues.add(path, 'is not JSON');
      return undefined;
    }
    const before = this.#issues.list.length;
    schema.check(value, path, this.#issues);
    return this.#issues.list.length === before ? (value as Infer<S>) : undefined;
  }

  all<S extends Schema<unknown>>(directory: string, schema: S): { readonly name: string; readonly value: Infer<S> }[] {
    return [...this.#files.keys()].flatMap((path) => {
      const [, place, name = ''] = PLACES.exec(path) ?? [];
      if (place !== directory) return [];
      const value = this.one(path, schema);
      return value === undefined ? [] : [{ name, value }];
    });
  }

  evalSets(manifest: Manifest): EvalSet[] {
    return manifest.evals.flatMap((set) => {
      const path = `evals/${set.id}.jsonl`;
      this.#used.add(path);
      const text = this.#files.get(path);
      if (text === undefined) this.#issues.add(path, 'is missing: pack.json names this set');
      if (text === undefined) return [];
      const cases = parseCases(set, text, path, this.#issues);
      if (set.kind !== 'retrieval') return [{ ...set, cases }];
      const beside = `evals/${set.id}.documents.jsonl`;
      this.#used.add(beside);
      const documents = this.#files.get(beside);
      if (documents === undefined) this.#issues.add(beside, 'is missing: the questions of this set are asked of it');
      return [{ ...set, cases, documents: documents === undefined ? [] : parseDocuments(documents, beside, this.#issues) }];
    });
  }

  /** A file that nothing reads is a mistake, or something that was not meant to be signed. */
  leftOver(): void {
    for (const path of this.#files.keys()) {
      if (!this.#used.has(path) && !IGNORED.test(path)) this.#issues.add(path, path.startsWith('evals/') ? 'is not a set that pack.json names' : 'has no place in a pack');
    }
  }
}

/** Parses and checks every file for itself. What the parts say about each other is checked by `checkReferences`. */
export function readContent(files: PackFiles, issues: Issues): PackContent | undefined {
  const reader = new Reader(files, issues);
  const manifest = reader.one('pack.json', manifestFile);
  if (!files.has('pack.json')) issues.add('pack.json', 'is missing');
  const values = <S extends Schema<unknown>>(directory: string, schema: S): Infer<S>[] => reader.all(directory, schema).map(({ value }) => value);
  const agents = values('agents', agentFile);
  const actions = values('actions', actionsFile).flatMap((file) => file.actions);
  const workflows = values('workflows', workflowFile);
  const connections = values('connections', connectionFile);
  const routing = reader.one('routing.json', routingFile)?.rules ?? [];
  const rules = reader.one('rules.json', jsonObject);
  const fixtures: Record<string, FixtureDoc> = {};
  for (const { name, value } of reader.all('fixtures', fixturesFile)) {
    for (const [actionId, fixture] of Object.entries(value.fixtures)) {
      if (Object.hasOwn(fixtures, actionId)) issues.add(`fixtures/${name}.json`, `${actionId} has demonstration data already`);
      fixtures[actionId] = fixture;
    }
  }
  const tables = Object.fromEntries(reader.all('data', json).map(({ name, value }) => [name, value]));
  const evals = manifest ? reader.evalSets(manifest) : [];
  reader.leftOver();
  return manifest && { manifest, agents, actions, routing, workflows, ...(rules ? { rules } : {}), connections, fixtures, tables, evals };
}
