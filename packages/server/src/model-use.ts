/** Whether documents and questions about them may go to a model: under the same ceilings as a turn. */
import { autonomyAllows, autonomyCeiling, tryCurrentTenantContext, type AutonomyLevel, type PackRegistryPort, type TenantScope } from '@ameen/kernel';
import type { RuntimeMode } from '@ameen/agent-runtime';

const LEVEL = /^L[0-9]$/;

/**
 * The lowest of the ceilings of the tenant, its packs and its overlays decides. Outside of the
 * tenant's own flow, where the packs cannot be served, and in any mode but the normal one, the
 * answer is no: words then find the passages.
 */
export function mayCallModelOf(packs: Pick<PackRegistryPort, 'section'>, modeOf: (scope: TenantScope) => Promise<RuntimeMode>): (scope: TenantScope) => Promise<boolean> {
  return async (scope) => {
    const tenant = tryCurrentTenantContext()?.tenant;
    if (tenant?.id !== scope.tenantId) return false;
    try {
      const own = (await packs.section<{ readonly ceiling: string }>(scope, 'autonomy'))?.content.ceiling;
      if (own === undefined || !LEVEL.test(own)) return false;
      return autonomyAllows(autonomyCeiling(tenant.autonomyCeiling, own as AutonomyLevel), 'L1') && (await modeOf(scope)) === 'normal';
    } catch {
      return false;
    }
  };
}
