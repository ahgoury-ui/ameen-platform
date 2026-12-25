/**
 * What a tenant's packs and overlays define, behind the kernel's `PackRegistryPort`. A tenant sees
 * the packs it has installed and its own overlays over them, and nothing of another tenant. When
 * any of its packs cannot be served as a whole, nothing of them is: every call refuses.
 */
import {
  ErrorCodes, PlatformError, autonomyRank, canonicalJson, cryptoRegistry, deepFreeze, tenantIdOf,
  type ActionBinding, type ActionDef, type AutonomyLevel, type CryptoRegistry, type JsonObject, type JsonValue, type PackRegistryPort, type PackSection, type PackSummary, type TenantScope,
} from './kernel.js';
import type { PackHook } from './hooks.js';
import { hookRef } from './hooks.js';
import type { LoadedPack } from './loader.js';
import type { ActiveOverlay, Overlays } from './overlay-store.js';
import { applyOverlay, type OverlayLimits } from './overlay.js';
import { MAX_PACKS_COST } from './patterns.js';
import { SECTIONS, answerOf, serve, type SectionName, type Served } from './served.js';

const CACHE_ENTRIES = 256;
/** Each pack can have an overlay, and each overlay its own time for patterns: decision 0033. */
const MAX_PACKS = 4;

export interface RegistryOptions extends OverlayLimits {
  readonly packs: readonly LoadedPack[];
  /**
   * The ids of the packs the tenant has installed (`Tenant.packIds`), in order. Asked inside the
   * tenant's own flow, so read them from its context (`currentTenant()`), not in the platform scope.
   */
  readonly installed: (scope: TenantScope) => Promise<readonly string[]>;
  readonly overlays?: Pick<Overlays, 'active'>;
  readonly crypto?: CryptoRegistry;
}

export interface PackRegistry extends PackRegistryPort {
  /** The hook a binding names, for a tenant that has the pack of the hook installed. For the action gateway. */
  readonly hooks: (scope: TenantScope, ref: string) => Promise<PackHook | undefined>;
  /** Demonstration data of the tenant's packs. The action gateway asks it only for a tenant in demonstration mode. */
  readonly fixtures: { get(scope: TenantScope, ref: string, operation: string | undefined, args: JsonObject): Promise<JsonValue | undefined> };
}

interface Effective {
  readonly summaries: readonly PackSummary[];
  readonly served: readonly Served[];
  /** Of the tenant's packs only, by the name a binding uses. */
  readonly hooks: ReadonlyMap<string, PackHook>;
  readonly actions: ReadonlyMap<string, ActionDef>;
  readonly sections: Map<string, PackSection>;
}

const unavailable = (detail: string, cause?: unknown): PlatformError => new PlatformError(ErrorCodes.UNAVAILABLE, `packs: ${detail}`, cause === undefined ? {} : { cause });

/** Tenant-wide settings from several packs: for each, the strictest. Records are kept for the longest time any pack asks, everything else for the shortest. */
function settings(served: readonly Served[]): Readonly<Record<'autonomy' | 'retention' | 'locales', JsonValue>> {
  const levels = served.map(({ manifest }) => manifest.autonomy.ceiling as AutonomyLevel);
  const rules: Record<string, number> = {};
  for (const { manifest } of served) {
    for (const [name, days] of Object.entries(manifest.retention.rules)) rules[name] = !Object.hasOwn(rules, name) ? days : ['ledger', 'consent', 'requests'].includes(name) ? Math.max(rules[name] as number, days) : Math.min(rules[name] as number, days);
  }
  return {
    autonomy: { ceiling: levels.reduce((lowest, level) => (autonomyRank(level) < autonomyRank(lowest) ? level : lowest), levels[0] ?? 'L0') },
    retention: { rules },
    locales: served.map(({ manifest }) => ({ pack: manifest.id, locales: manifest.locales, default: manifest.defaultLocale })),
  };
}

function combine(packs: readonly LoadedPack[], served: readonly Served[]): Effective {
  const actions = new Map<string, ActionDef>();
  const agents = new Set<string>();
  for (const { actions: own, lists } of served) {
    for (const [id, action] of own) {
      if (actions.has(id)) throw unavailable(`two packs of this tenant define ${id}`);
      actions.set(id, action);
    }
    for (const { id } of lists.agents) {
      if (agents.has(String(id))) throw unavailable(`two packs of this tenant define the agent ${String(id)}`);
      agents.add(String(id));
    }
  }
  const hooks = new Map(packs.flatMap((pack) => [...pack.hooks].map(([name, hook]) => [hookRef(pack.id, name), hook] as const)));
  return { summaries: deepFreeze(packs.map(({ id, version }): PackSummary => ({ id, version, verified: true }))), served, hooks, actions, sections: new Map() };
}

/** The tenant's packs with its overlays over them. Built once for each content, and read from storage each time what the content is. */
function effectiveOf(options: RegistryOptions): (scope: TenantScope) => Promise<Effective> {
  const packs = new Map(options.packs.map((pack) => [pack.id, pack]));
  if (packs.size !== options.packs.length) throw new PlatformError(ErrorCodes.CONFLICT, 'packs: one pack was loaded twice');
  const cache = new Map<string, Effective>();

  const build = (chosen: readonly LoadedPack[], overlays: readonly (ActiveOverlay | undefined)[]): Effective => {
    const served = chosen.map((pack, index) => {
      const active = overlays[index];
      if (!active) return serve(pack.content, pack.content, undefined);
      try {
        return serve(applyOverlay(pack.content, active.overlay, new Set(pack.hooks.keys()), options), pack.content, active.digest);
      } catch (error) {
        // Leaving the overlay out would take away what the tenant made stricter.
        throw unavailable(`the overlay of this tenant does not fit ${pack.id} ${pack.version}`, error);
      }
    });
    return combine(chosen, served);
  };

  return async (scope) => {
    const tenant = tenantIdOf(scope);
    const ids = await options.installed(scope);
    if (ids.length > MAX_PACKS) throw unavailable(`a tenant can have ${MAX_PACKS} packs`);
    const chosen = ids.map((id) => {
      const pack = packs.get(id);
      if (!pack) throw unavailable(`the pack ${id} of this tenant is not loaded`);
      return pack;
    });
    if (new Set(ids).size !== ids.length) throw unavailable('a pack is installed twice');
    if (chosen.reduce((sum, pack) => sum + pack.patternCost, 0) > MAX_PACKS_COST) throw unavailable('the patterns of the packs of this tenant can take too long together');
    const overlays = await Promise.all(chosen.map((pack) => options.overlays?.active(scope, pack.id)));
    const key = canonicalJson([tenant, chosen.map((pack, index) => [pack.id, pack.signature.digest, overlays[index]?.digest ?? null])]);
    let found = cache.get(key);
    if (!found) {
      found = build(chosen, overlays);
      if (cache.size >= CACHE_ENTRIES) cache.clear();
      cache.set(key, found);
    }
    return found;
  };
}

export function createPackRegistry(options: RegistryOptions): PackRegistry {
  const crypto = options.crypto ?? cryptoRegistry;
  const effective = effectiveOf(options);

  const sectionOf = (from: Effective, name: SectionName): PackSection => {
    const known = from.sections.get(name);
    if (known) return known;
    const content = name === 'autonomy' || name === 'retention' || name === 'locales' ? settings(from.served)[name] : from.served.flatMap(({ lists }) => lists[name]);
    const section = deepFreeze({ name, version: crypto.formatDigest(crypto.hash('sha-256', canonicalJson(content))), content });
    from.sections.set(name, section);
    return section;
  };

  return Object.freeze({
    packs: async (scope: TenantScope) => (await effective(scope)).summaries,
    actions: async (scope: TenantScope) => [...(await effective(scope)).actions.values()],
    action: async (scope: TenantScope, actionId: string) => (await effective(scope)).actions.get(actionId),
    async defaultBinding(scope: TenantScope, actionId: string): Promise<ActionBinding | undefined> {
      for (const { bindings } of (await effective(scope)).served) if (bindings.has(actionId)) return bindings.get(actionId);
      return undefined;
    },
    async section<T extends JsonValue>(scope: TenantScope, name: string): Promise<PackSection<T> | undefined> {
      const from = await effective(scope);
      return SECTIONS.includes(name as SectionName) && from.served.length > 0 ? (sectionOf(from, name as SectionName) as PackSection<T>) : undefined;
    },
    hooks: async (scope: TenantScope, ref: string) => (await effective(scope)).hooks.get(ref),
    fixtures: Object.freeze({
      async get(scope: TenantScope, ref: string, _operation: string | undefined, args: JsonObject): Promise<JsonValue | undefined> {
        for (const { fixtures } of (await effective(scope)).served) {
          const fixture = fixtures.get(ref);
          if (fixture) return answerOf(fixture, args);
        }
        return undefined;
      },
    }),
  } satisfies PackRegistry);
}
