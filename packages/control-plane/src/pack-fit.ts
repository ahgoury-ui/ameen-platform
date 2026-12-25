/** Which packs could be served to a tenant: asked of the registry itself, which builds what it would serve. */
import { ErrorCodes, isPlatformError, type JsonObject, type TenantScope } from '@ameen/kernel';
import { createShelf, readPackReference } from '@ameen/packs';
import type { ControlPlaneDeps } from './deps.js';

export interface PackFit {
  /** Why what the tenant has now cannot be served. */
  readonly problem?: string;
  /** For each loaded version of each of its packs: whether it could be served in place of the one it has, with its overlays and beside its other packs. */
  readonly versions: readonly { readonly pack: string; readonly version: string; readonly current: boolean; readonly fits: boolean; readonly problem?: string }[];
}

const FINDINGS: readonly string[] = [ErrorCodes.UNAVAILABLE, ErrorCodes.INTEGRITY_FAILED, ErrorCodes.VALIDATION_FAILED];

/** Call in the tenant's flow. */
export async function packFit({ packs, registry }: Pick<ControlPlaneDeps, 'packs' | 'registry'>, scope: TenantScope, packIds: readonly string[]): Promise<PackFit> {
  const shelf = createShelf(packs);
  const problemOf = async (references: readonly string[]): Promise<{ readonly problem?: string }> => {
    try {
      await registry.tryPacks(references, scope);
      return {};
    } catch (error) {
      if (isPlatformError(error) && FINDINGS.includes(error.code)) return { problem: error.message.slice(0, 500) };
      throw error;
    }
  };
  const versions: PackFit['versions'][number][] = [];
  for (const [index, reference] of packIds.entries()) {
    const id = readPackReference(reference)?.id ?? reference;
    for (const { version } of shelf.versions(id)) {
      const found = await problemOf(packIds.with(index, `${id}@${version}`));
      versions.push({ pack: id, version, current: shelf.find(reference)?.version === version, fits: found.problem === undefined, ...found });
    }
  }
  return { ...(await problemOf(packIds)), versions };
}

/** A tenant's packs as they are, also when they cannot be served: then with the reason, which is what whoever looks came for. */
export async function packsOf(deps: Pick<ControlPlaneDeps, 'packs' | 'registry' | 'overlays'>, scope: TenantScope, packIds: readonly string[]): Promise<JsonObject> {
  const shelf = createShelf(deps.packs);
  const { problem, versions } = await packFit(deps, scope, packIds);
  const items = await Promise.all(packIds.map(async (reference) => {
    const { id, version } = readPackReference(reference) ?? { id: reference };
    const pack = shelf.find(reference);
    const fit = await deps.overlays.fit(scope, id);
    // What cannot be read as an approved overlay is not shown as one: `fit` says what is wrong with it.
    const overlay = fit?.digest === undefined ? null : ((await deps.overlays.active(scope, id)) ?? null);
    return { id, version: pack?.version ?? version ?? null, verified: pack !== undefined, overlay, fit: fit ?? null, versions: versions.filter((one) => one.pack === id), ...(problem === undefined ? {} : { problem }) };
  }));
  return { items: JSON.parse(JSON.stringify(items)) as JsonObject[] };
}
