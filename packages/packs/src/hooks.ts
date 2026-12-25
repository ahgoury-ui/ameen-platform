/**
 * Pack hooks: the code of a pack, for what cannot be data. A pack's files never cause code to be
 * loaded. Hook modules are imported by name in the deployment's own code (packs/hooks.ts) and
 * handed to the loader as a map; a pack can only name a hook that its own module registered.
 */
import { ErrorCodes, PlatformError, deepFreeze, type ActionDef, type ActorRef, type CustomerRef, type JsonObject, type JsonValue, type TenantScope } from './kernel.js';

/** What the action gateway gives a hook. The same shape as the gateway's own type, which this layer may not import. */
export interface PackHookInput {
  readonly action: ActionDef;
  readonly args: JsonObject;
  readonly params: JsonObject;
  readonly actor: ActorRef;
  readonly customer: CustomerRef;
  readonly idempotencyKey: string;
  readonly signal: AbortSignal;
}
export type PackHook = (scope: TenantScope, input: PackHookInput) => Promise<JsonValue>;

/** The hooks of one pack, as its `hooks/index.ts` exports them. */
export interface HookModule {
  readonly pack: string;
  /** The version of the pack this code was written for. A pack of another version does not load with it. */
  readonly version: string;
  /** Makes the hooks from the pack's own tables (`data/*.json`), which were verified with the pack. Throws when a table is not usable. */
  create(tables: Readonly<Record<string, JsonValue>>): Readonly<Record<string, PackHook>>;
}
/** Hook modules by pack id, or by `id@version` where several versions of a pack are loaded. */
export type HookModules = Readonly<Record<string, HookModule>>;

const NAME = /^[a-z][a-z0-9_-]{0,63}$/;

/** How a binding names a hook of a pack. */
export const hookRef = (packId: string, name: string): string => `${packId}.${name}`;

export function createHooks(modules: HookModules, pack: { readonly id: string; readonly version: string }, tables: Readonly<Record<string, JsonValue>>): ReadonlyMap<string, PackHook> {
  const refuse = (detail: string, cause?: unknown): PlatformError => new PlatformError(ErrorCodes.VALIDATION_FAILED, `the hooks of ${pack.id}: ${detail}`, cause === undefined ? {} : { cause });
  const module = [`${pack.id}@${pack.version}`, pack.id].map((key) => (Object.hasOwn(modules, key) ? modules[key] : undefined)).find((found) => found !== undefined);
  if (!module) return new Map();
  if (module.pack !== pack.id || module.version !== pack.version) throw refuse(`were written for ${module.pack} ${module.version}, and this is ${pack.id} ${pack.version}`);
  let made: Readonly<Record<string, PackHook>>;
  try {
    made = module.create(deepFreeze(structuredClone(tables)));
  } catch (error) {
    throw refuse(`do not take the tables of the pack: ${error instanceof Error ? error.message : 'unknown'}`, error);
  }
  const entries = Object.entries(made);
  for (const [name, hook] of entries) if (!NAME.test(name) || typeof hook !== 'function') throw refuse(`${name.slice(0, 64)} is not a usable hook`);
  return new Map(entries);
}
