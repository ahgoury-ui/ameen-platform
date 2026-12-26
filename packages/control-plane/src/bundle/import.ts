/**
 * A bundle put into force. It waits for a second person like any change; whoever asks and whoever
 * approves must each hold what they would need to change every part of it alone, so that nothing
 * passes inside a bundle that would not pass by itself. What was there before is kept as a bundle
 * of its own: going back is importing that one, and it needs a second person too.
 */
import { ErrorCodes, PlatformError, canonicalJson, currentTenant, isoTimestamp, type JsonObject, type JsonValue, type Principal, type Tenant, type TenantScope } from '@ameen/kernel';
import type { ChangeKind } from '@ameen/policy';
import { actorOf, type ControlPlaneDeps } from '../deps.js';
import { invalid } from '../input.js';
import { digestText, only } from '../kinds.js';
import { BundleRefused, MAX_BUNDLE_CHARS, asJson, openBundle, sealBundle, type Bundle, type BundleContent } from './format.js';
import { differences, same, type Part } from './part.js';
import { checkParts, partsOf } from './parts.js';

export const IMPORT_KIND = 'config.bundle.import';
const BUNDLES = 'control.bundles';
const IMPORTS = 'control.imports';
const NEWEST = { orderBy: { field: 'order', direction: 'desc' } } as const;
const DIGEST = /^sha-256:[A-Za-z0-9_-]{43}$/;

export interface ImportEntry {
  readonly changeId: string;
  readonly at: string;
  readonly by: string;
  /** The content before and the content asked for. */
  readonly before: string;
  readonly wanted: string;
  readonly state: 'started' | 'applied';
  /** What stayed as it was although the bundle has it otherwise. */
  readonly kept: readonly string[];
}

export interface PartDifference {
  readonly part: string;
  readonly current: JsonValue;
  readonly wanted: JsonValue;
}

/** What of a tenant's record belongs into a bundle: all that the operator decides, without the state of the moment. */
export function tenantPart({ status: _status, createdAt: _createdAt, updatedAt: _updatedAt, ...rest }: Tenant): JsonObject {
  return asJson(rest);
}

export interface Bundles {
  readonly kind: ChangeKind;
  /** The tenant's configuration as it is now. Call in the tenant's flow, as everything here. */
  collect(scope: TenantScope): Promise<BundleContent>;
  export(scope: TenantScope, by: Principal): Promise<Bundle>;
  /** Opens a bundle and keeps it. A refusal is recorded. */
  take(scope: TenantScope, value: unknown, by: Principal): Promise<string>;
  /** The content of a change to a bundle that was taken. */
  payload(scope: TenantScope, digest: string): Promise<JsonObject>;
  compare(scope: TenantScope, digest: string): Promise<readonly PartDifference[]>;
  history(scope: TenantScope, page: { readonly limit: number; readonly cursor?: string }): Promise<{ readonly items: readonly ImportEntry[]; readonly cursor?: string }>;
  /** What was in force before the latest import. */
  previous(scope: TenantScope): Promise<string | undefined>;
  /** Makes the tenant's configuration that of an opened bundle. For the kinds of change that end in it. */
  putInForce(input: { readonly scope: TenantScope; readonly bundle: Bundle; readonly by: Principal; readonly changeId: string; readonly platform: boolean }): Promise<readonly string[]>;
  readonly parts: readonly Part[];
}

const conflict = (detail: string): PlatformError => new PlatformError(ErrorCodes.CONFLICT, `control plane: ${detail}`);

/** What reads and compares. */
function readerOf(deps: ControlPlaneDeps, parts: readonly Part[]) {
  const { storage } = deps;
  const collect = async (scope: TenantScope): Promise<BundleContent> => {
    const content: Record<string, JsonValue> = { tenant: tenantPart(currentTenant()) };
    for (const part of parts) content[part.name] = await part.collect(scope);
    return content;
  };
  const load = async (scope: TenantScope, digest: string): Promise<Bundle> => {
    if (!DIGEST.test(digest)) throw invalid('this does not name a bundle');
    const stored = await storage.documents.get<JsonObject>(scope, BUNDLES, digest.slice('sha-256:'.length));
    if (!stored) throw new PlatformError(ErrorCodes.NOT_FOUND, 'control plane: there is no such bundle');
    const bundle = await openBundle(deps, stored.value, scope.tenantId);
    if (bundle.manifest.content !== digest) throw new BundleRefused('content_changed');
    checkParts(parts, bundle.content);
    return bundle;
  };
  const keep = async (scope: TenantScope, bundle: Bundle): Promise<string> => {
    await storage.documents.put(scope, BUNDLES, bundle.manifest.content.slice('sha-256:'.length), asJson(bundle));
    return bundle.manifest.content;
  };
  const changed = (wanted: BundleContent, current: BundleContent): readonly Part[] => parts.filter(({ name }) => !same(wanted[name], current[name]));
  return { collect, load, keep, changed };
}
type Reader = ReturnType<typeof readerOf>;

/** Whether this person may make or approve every change the bundle would make. */
async function allowed({ identity }: ControlPlaneDeps, { changed }: Reader, scope: TenantScope, who: Principal, wanted: BundleContent, current: BundleContent, as: 'maker' | 'checker'): Promise<void> {
  // The packs of a tenant are the operator's decision: a bundle made with others is not for this tenant as it is now.
  if (!same((wanted['tenant'] as JsonObject)['packIds'], (current['tenant'] as JsonObject)['packIds'])) throw conflict('the bundle was made with other packs; ask the operator of the platform');
  for (const part of changed(wanted, current)) {
    await identity.authorize(scope, who, part[as]);
    await part.permits?.(scope, who, wanted[part.name] as JsonValue, current[part.name] as JsonValue, as);
  }
}

/** Whether all that differs in a part is what was left as it is on purpose. */
function isSpared({ name, key }: Part, items: Set<string> | 'all' | undefined, wanted: BundleContent, reached: BundleContent): boolean {
  if (items === undefined || items === 'all' || !key) return items === 'all';
  return differences(wanted[name] as JsonValue, reached[name] as JsonValue, key).every((one) => items.has(one.key));
}

function applierOf(deps: ControlPlaneDeps, reader: Reader): Bundles['putInForce'] {
  const { storage, trust, clock, crypto } = deps;
  return async ({ scope, bundle, by, changeId, platform }) => {
    const { collect, keep, changed } = reader;
    const [wanted, current] = [bundle.content, await collect(scope)];
    // Whoever carries it out is asked as whoever proposed it was, before anything changes.
    await allowed(deps, reader, scope, by, wanted, current, 'maker');
    const [at, actor, kept] = [isoTimestamp(clock), actorOf(by), [] as string[]];
    /** The parts of which something stays: which of its items, or all of it. */
    const spared = new Map<string, Set<string> | 'all'>();
    const keeps = (part: string) => (note: string, item?: string): void => {
      kept.push(note);
      const items = spared.get(part);
      spared.set(part, item === undefined || items === 'all' ? 'all' : new Set([...(items ?? []), item]));
    };
    const before = await keep(scope, await sealBundle(deps, scope.tenantId, at, current));
    // By time; one change is applied once.
    const id = `${String(clock.now()).padStart(15, '0')}.${changeId}`;
    const entry = { order: id, changeId, at, by: by.id, before, wanted: bundle.manifest.content };
    await trust.ledger.append(scope, { type: 'config.bundle.applying', actor, subject: `bundle:${entry.wanted}`, data: { changeId, before, parts: changed(wanted, current).map(({ name }) => name) }, occurredAt: at });
    await storage.documents.put(scope, IMPORTS, id, { ...entry, state: 'started', kept }, { ifVersion: 0 });
    for (const part of changed(wanted, current)) {
      if (!same(await part.collect(scope), current[part.name])) throw conflict(`${part.name} was changed meanwhile`);
      await part.apply({ scope, by, actor, changeId, platform, keeps: keeps(part.name) }, wanted[part.name] as JsonValue, current[part.name] as JsonValue);
    }
    if (!same((wanted['tenant'] as JsonObject), current['tenant'])) kept.push('tenant: what the operator of the platform sets stays as it is');
    const reached = await collect(scope);
    const after = digestText({ crypto }, reached);
    const wrong = changed(wanted, reached).filter((part) => !isSpared(part, spared.get(part.name), wanted, reached));
    if (wrong.length > 0) throw conflict(`the configuration is not what the bundle holds in ${wrong.map(({ name }) => name).join(', ')}; it was changed meanwhile`);
    await trust.ledger.append(scope, { type: 'config.bundle.applied', actor, subject: `bundle:${entry.wanted}`, data: { changeId, after, kept }, occurredAt: isoTimestamp(clock) });
    await storage.documents.put(scope, IMPORTS, id, { ...entry, state: 'applied', kept });
    return kept;
  };
}

function kindOf(deps: ControlPlaneDeps, reader: Reader, putInForce: Bundles['putInForce']): ChangeKind {
  const read = (payload: JsonObject): { readonly bundle: string; readonly replaces: string } => {
    only(payload, 'bundle', 'replaces');
    const { bundle, replaces } = payload;
    if (typeof bundle !== 'string' || typeof replaces !== 'string' || !DIGEST.test(bundle) || !DIGEST.test(replaces)) throw invalid('this is not a change of this kind');
    return { bundle, replaces };
  };
  const over = async (scope: TenantScope, replaces: string): Promise<BundleContent> => {
    const current = await reader.collect(scope);
    if (digestText(deps, current) !== replaces) throw conflict('the configuration was changed since this was asked for');
    return current;
  };
  return {
    kind: IMPORT_KIND, proposePermission: 'config.propose', approvePermission: 'config.approve', breakGlass: false,
    subjectOf: (payload) => `bundle:${read(payload).bundle}`,
    async permits(scope, who, payload, as) {
      const { bundle, replaces } = read(payload);
      const { content } = await reader.load(scope, bundle);
      await allowed(deps, reader, scope, who, content, await over(scope, replaces), as);
    },
    async apply(scope, { id, payload, by }) {
      const { bundle, replaces } = read(payload);
      const opened = await reader.load(scope, bundle);
      await over(scope, replaces);
      await putInForce({ scope, bundle: opened, by, changeId: id, platform: false });
    },
  };
}

export function createBundles(deps: ControlPlaneDeps): Bundles {
  const { storage, trust, clock } = deps;
  const parts = partsOf(deps);
  const reader = readerOf(deps, parts);
  const putInForce = applierOf(deps, reader);
  const { collect, load, keep } = reader;
  const note = (scope: TenantScope, by: Principal, type: string, subject: string, data: JsonObject): Promise<unknown> => trust.ledger.append(scope, { type, actor: actorOf(by), subject, data, occurredAt: isoTimestamp(clock) });
  return Object.freeze({
    kind: kindOf(deps, reader, putInForce),
    parts, collect, putInForce,
    async export(scope: TenantScope, by: Principal) {
      const bundle = await sealBundle(deps, scope.tenantId, isoTimestamp(clock), await collect(scope));
      // Nobody is given a file that could not be taken back.
      if (canonicalJson(asJson(bundle)).length > MAX_BUNDLE_CHARS) throw new BundleRefused('too_large');
      await note(scope, by, 'config.bundle.exported', `bundle:${bundle.manifest.content}`, {});
      return bundle;
    },
    async take(scope: TenantScope, value: unknown, by: Principal) {
      let bundle: Bundle;
      try {
        bundle = await openBundle(deps, value, scope.tenantId);
        checkParts(parts, bundle.content);
      } catch (error) {
        if (error instanceof PlatformError) await note(scope, by, 'config.bundle.refused', 'bundle:unread', { reason: error instanceof BundleRefused ? error.reason : 'not_a_bundle' });
        throw error;
      }
      await note(scope, by, 'config.bundle.taken', `bundle:${bundle.manifest.content}`, { exportedAt: bundle.manifest.exportedAt });
      return keep(scope, bundle);
    },
    payload: async (scope: TenantScope, digest: string) => ({ bundle: (await load(scope, digest)).manifest.content, replaces: digestText(deps, await collect(scope)) }),
    async compare(scope: TenantScope, digest: string) {
      const [{ content }, current] = [await load(scope, digest), await collect(scope)];
      return ['tenant', ...parts.map(({ name }) => name)].filter((part) => canonicalJson(content[part] as JsonValue) !== canonicalJson(current[part] as JsonValue)).map((part) => ({ part, current: current[part] as JsonValue, wanted: content[part] as JsonValue }));
    },
    async history(scope: TenantScope, page: { readonly limit: number; readonly cursor?: string }) {
      const found = await storage.documents.query<JsonObject>(scope, IMPORTS, { ...NEWEST, ...page });
      return { items: found.items.map(({ value }) => (({ order: _order, ...entry }) => entry as unknown as ImportEntry)(value)), ...(found.cursor === undefined ? {} : { cursor: found.cursor }) };
    },
    async previous(scope: TenantScope) {
      // One that was cut off, and asked for again, began where the first of them began: what they left half done was never in force as a whole.
      let before: string | undefined;
      for (const { value: entry } of (await storage.documents.query<JsonObject>(scope, IMPORTS, { ...NEWEST, limit: 100 })).items) {
        if (before !== undefined && entry['state'] === 'applied') break;
        before = entry['before'] as string;
      }
      return before;
    },
  } satisfies Bundles);
}
