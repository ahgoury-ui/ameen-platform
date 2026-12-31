/** What is in the archive of a tenant, read from the store a page at a time and written on as it comes. */
import { currentTenant, isoTimestamp, type HoldingKind, type JsonObject, type JsonValue, type TenantScope } from '@ameen/kernel';
import { jsonBytes, jsonLines, type TarFile } from '@ameen/trust';
import { BundleRefused, MAX_BUNDLE_CHARS, asJson, sealBundle } from '../bundle/format.js';
import type { Bundles } from '../bundle/import.js';
import type { ControlPlaneDeps } from '../deps.js';
import { fateOf } from './groups.js';

const PAGE = 50;
const KINDS = ['kv', 'documents', 'events', 'jobs', 'vectors'] as const satisfies readonly HoldingKind[];
const TURN = 'runtime.turn.';
const CASE = 'runtime.case.';
const SOURCES = 'knowledge.sources';

/** What the archive says about itself when all of it was read. */
export interface Tally {
  readonly leftOut: Map<string, string>;
  readonly notKnown: Set<string>;
  originals: number;
  runningTurns: number;
}

type Paged<T> = (cursor: { readonly cursor?: string }) => Promise<{ readonly items: readonly T[]; readonly cursor?: string }>;
async function* pages<T>(read: Paged<T>): AsyncGenerator<T> {
  let cursor: string | undefined;
  do {
    const page = await read(cursor === undefined ? {} : { cursor });
    yield* page.items;
    cursor = page.cursor;
  } while (cursor !== undefined);
}

/** Whoever has the archive must not be able to act for anybody with it. No member of these names holds anything else in what is taken along. */
const SECRET = /^(?:token|secret|password|apiKey|accessToken|refreshToken|privateKey)$/;
function withoutSecrets(value: JsonValue): JsonValue {
  if (Array.isArray(value)) return value.map((item) => withoutSecrets(item as JsonValue));
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, SECRET.test(key) && typeof item === 'string' ? '[left out]' : withoutSecrets(item as JsonValue)]));
}

async function* eventsOf({ storage: { events } }: ControlPlaneDeps, scope: TenantScope, stream: string): AsyncGenerator<JsonObject> {
  const { last, firstRetained } = await events.bounds(scope, stream);
  for (let after = firstRetained - 1; after < last; ) {
    const page = await events.read(scope, stream, { afterSequence: after, limit: PAGE });
    for (const { sequence, recordedAt, type, data } of page) yield { sequence, recordedAt, type, data } as unknown as JsonObject;
    const end = page.at(-1)?.sequence;
    if (end === undefined) return;
    after = end;
  }
}

/** Everything of one group, as lines. */
function linesOf(deps: ControlPlaneDeps, scope: TenantScope, kind: 'kv' | 'documents' | 'events', name: string): AsyncIterable<unknown> {
  const { storage: { kv, documents } } = deps;
  if (kind === 'kv') return pages((cursor) => kv.list(scope, name, { limit: PAGE, ...cursor }));
  return kind === 'documents' ? pages((cursor) => documents.query(scope, name, { limit: PAGE, ...cursor })) : eventsOf(deps, scope, name);
}

/** The turns that have ended. One that runs still has the words of the customer in it, and it is not known how it ends. */
async function* turnsOf(deps: ControlPlaneDeps, scope: TenantScope, tally: Tally): AsyncGenerator<object> {
  const { holdings } = deps.storage;
  for await (const stream of pages((cursor) => holdings.list(scope, 'events', { prefix: TURN, limit: 200, ...cursor }))) {
    const events: JsonObject[] = [];
    for await (const event of eventsOf(deps, scope, stream)) events.push(event);
    if (events.length === 0) continue;
    if (events.some(({ type }) => type === 'turn.completed')) yield { turn: stream.slice(TURN.length), events };
    else tally.runningTurns += 1;
  }
}

/** The cases that people answer, each with all its events. One whose events were removed is not named. */
async function* casesOf(deps: ControlPlaneDeps, scope: TenantScope): AsyncGenerator<object> {
  for await (const stream of pages((cursor) => deps.storage.holdings.list(scope, 'events', { prefix: CASE, limit: 200, ...cursor }))) {
    const events: JsonObject[] = [];
    for await (const event of eventsOf(deps, scope, stream)) events.push(event);
    if (events.length > 0) yield { case: stream.slice(CASE.length), events };
  }
}

async function* dataOf(deps: ControlPlaneDeps, scope: TenantScope, tally: Tally): AsyncGenerator<TarFile> {
  const line = (item: unknown): string => JSON.stringify(withoutSecrets(item as JsonValue));
  for (const kind of KINDS) {
    for await (const name of pages((cursor) => deps.storage.holdings.list(scope, kind, { limit: 200, ...cursor }))) {
      const fate = fateOf(name);
      if (fate.to === 'left') tally.leftOut.set(name.startsWith('knowledge.vectors.') ? 'knowledge.vectors' : name, fate.why);
      else if (fate.to === 'unknown') tally.notKnown.add(name);
      else if (fate.to === 'data' && kind !== 'jobs' && kind !== 'vectors') yield* jsonLines(`data/${kind}/${name}`, linesOf(deps, scope, kind, name), { line });
    }
  }
  yield* jsonLines('data/turns', turnsOf(deps, scope, tally), { line });
  yield* jsonLines('data/cases', casesOf(deps, scope), { line });
}

interface Original {
  readonly path: string;
  readonly source: string;
  readonly file: string;
  readonly title: string | null;
  readonly origin: JsonValue;
  readonly bytes: number;
}

/**
 * The documents answers come from: the text of each version, and the file itself where the platform
 * kept it. It keeps the files that pictures were read from, and of the others only their text.
 */
async function* documentsOf(deps: ControlPlaneDeps, scope: TenantScope, tally: Tally): AsyncGenerator<TarFile> {
  const { blobs, documents } = deps.storage;
  const originals: Original[] = [];
  const texts: { readonly key: string }[] = [];
  const listed = (): AsyncGenerator<{ readonly key: string; readonly size: number }> => pages((cursor) => blobs.list(scope, { limit: 200, ...cursor }));
  for await (const { key } of listed()) {
    const [root = '', source = '', file = '', part] = key.split('/');
    if (root !== 'knowledge') tally.notKnown.add(`blob ${root}`);
    else if (part === undefined || part === 'marks') texts.push({ key });
    else if (part === 'original') {
      const found = await blobs.get(scope, key);
      if (!found) continue;
      const terms = ((await documents.get<JsonObject>(scope, SOURCES, source))?.value ?? {}) as Record<string, { terms?: { title?: string; origin?: JsonValue } } | null>;
      const of = [terms['active'], terms['waiting'], terms['wanted']].find((one) => JSON.stringify(one ?? null).includes(JSON.stringify(file)))?.terms;
      const path = `originals/${String(originals.length + 1).padStart(6, '0')}`;
      originals.push({ path, source, file, title: of?.title ?? null, origin: of?.origin ?? null, bytes: found.bytes.byteLength });
      yield { path, bytes: found.bytes };
    }
  }
  tally.originals = originals.length;
  yield { path: 'originals/index.json', bytes: jsonBytes(originals) };
  yield* jsonLines('texts', (async function* () {
    for (const { key } of texts) {
      const [, source, version, part] = key.split('/');
      const found = await blobs.get(scope, key);
      if (found) yield { source, version, ...(part === undefined ? {} : { part }), content: JSON.parse(new TextDecoder().decode(found.bytes)) as JsonValue };
    }
  })());
}

/** The signed bundle with which the configuration can be put in force again, unless it is too long to be taken back. */
async function configurationOf(deps: ControlPlaneDeps, bundles: Bundles, scope: TenantScope, tally: Tally): Promise<readonly TarFile[]> {
  try {
    const bundle = asJson(await sealBundle(deps, scope.tenantId, isoTimestamp(deps.clock), await bundles.collect(scope)));
    if (JSON.stringify(bundle).length > MAX_BUNDLE_CHARS) throw new BundleRefused('too_large');
    return [{ path: 'configuration.json', bytes: jsonBytes(bundle) }];
  } catch (error) {
    if (!(error instanceof BundleRefused)) throw error;
    tally.leftOut.set('configuration.json', 'The configuration is too long for one file that could be put in force again. All of it is under data and texts.');
    return [];
  }
}

const READ_ME = `Everything the platform keeps of this tenant.

tenant.json         the tenant itself: languages, packs, where its data may be
configuration.json  its configuration as a signed bundle, which this platform can put in force again
data/               the records of the platform by the way they are stored and group by group, a line
                    of JSON for each. The conversations are under data/turns, and those in
                    which a person answered under data/cases
texts/              the text of its documents, as answers quote it
originals/          the files of those documents of which the platform kept the file. index.json says
                    which is which. Of a document that was read as text, only the text is kept
ledger/             the whole ledger, signed, as an export that can be checked by itself
manifest.json       the list of all files with their digests, what was left out and why;
                    signature.json signs it

There are personal data in it: who gets it answers for them. Values of secrets are not in it, only
the names of the places where they are kept.

To check it: npm run verify:ledger -- <this file> --keys <public keys of the operator>
`;

export async function* contentOf(deps: ControlPlaneDeps, bundles: Bundles, scope: TenantScope, tally: Tally): AsyncGenerator<TarFile> {
  yield { path: 'read-me.txt', bytes: new TextEncoder().encode(READ_ME) };
  yield { path: 'tenant.json', bytes: jsonBytes(currentTenant()) };
  yield* await configurationOf(deps, bundles, scope, tally);
  yield* dataOf(deps, scope, tally);
  yield* documentsOf(deps, scope, tally);
  // Last, so that it holds whatever was recorded while the rest was read.
  yield* jsonLines('ledger', deps.trust.ledger.export(scope), { line: (item) => item as string });
}
