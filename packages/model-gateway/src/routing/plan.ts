/**
 * Which routes a call may use, in which order. A route that is left out is left out for good: no
 * later step, no retry and no fallback adds one. What is not known counts as not allowed.
 */
import { ErrorCodes, isRegionAllowed, type PlatformError, type Tenant } from '@ameen/kernel';
import { fail } from '../common.js';
import type { GatewayConfig, RouteConfig, RoutedTask } from './config.js';
import type { RolloutView } from './rollout.js';
import type { TenantModelSettings } from './settings.js';

export interface Needs {
  readonly tools: boolean;
  readonly forcedTools: boolean;
  readonly schema: boolean;
  /** How many stop texts the call has. */
  readonly stops: number;
  /** An answer in a given form, with tools offered as well. */
  readonly outputWithTools: boolean;
}

export type RejectionReason = 'not_allowed_for_tenant' | 'residency' | 'missing_feature' | 'budget' | 'no_price' | 'not_in_service';

export interface Rejection {
  readonly route: string;
  readonly reason: RejectionReason;
}

export interface Plan {
  readonly candidates: readonly RouteConfig[];
  readonly rejected: readonly Rejection[];
}

export const regionOf = (config: GatewayConfig, route: RouteConfig): string | undefined => route.region ?? config.providers[route.provider]?.region;

/** Why this tenant's call may not go to this route, whatever else speaks for it. */
export function rejectionOf(config: GatewayConfig, route: RouteConfig, tenant: Tenant, settings: TenantModelSettings, needs: Needs): RejectionReason | undefined {
  if (settings.allowedRoutes !== '*' && !settings.allowedRoutes.includes(route.id)) return 'not_allowed_for_tenant';
  if (!isRegionAllowed(tenant.residency, regionOf(config, route))) return 'residency';
  const { features } = route;
  if ((needs.tools && !features.tools) || (needs.forcedTools && !features.forcedTools) || (needs.schema && features.schema === 'none')) return 'missing_feature';
  if (needs.stops > features.maxStops || (needs.outputWithTools && !features.outputWithTools)) return 'missing_feature';
  return undefined;
}

export function planRoutes(config: GatewayConfig, task: RoutedTask, tenant: Tenant, settings: TenantModelSettings, needs: Needs, view?: Pick<RolloutView, 'serving'>): Plan {
  const use = task === 'embed' ? 'embedding' : 'chat';
  const tiers = config.tasks[task] ?? [];
  const fitting = tiers.flatMap((tier) => config.routes.filter((route) => route.tier === tier && route.use === use));
  const order = view?.serving(fitting.map(({ id }) => id));
  const serving = order ? order.flatMap((id) => fitting.find((route) => route.id === id) ?? []) : fitting;
  const candidates: RouteConfig[] = [];
  const rejected: Rejection[] = fitting.filter((route) => !serving.includes(route)).map(({ id }) => ({ route: id, reason: 'not_in_service' }));
  for (const route of serving) {
    const reason = rejectionOf(config, route, tenant, settings, needs);
    if (reason) rejected.push({ route: route.id, reason });
    else candidates.push(route);
  }
  return { candidates, rejected };
}

/**
 * Why nothing is left. Residency is named when a route the tenant allows was refused for it: that
 * is the reason an operator has to look at.
 */
export function nothingLeft(plan: Plan): PlatformError {
  const has = (reason: RejectionReason): boolean => plan.rejected.some((rejection) => rejection.reason === reason);
  if (has('residency')) return fail(ErrorCodes.RESIDENCY_VIOLATION, 'residency');
  if (has('missing_feature')) return fail(ErrorCodes.UNAVAILABLE, 'no_capable_route');
  if (has('not_allowed_for_tenant')) return fail(ErrorCodes.POLICY_DENIED, 'no_allowed_route');
  if (has('not_in_service')) return fail(ErrorCodes.UNAVAILABLE, 'no_route_in_service');
  return fail(ErrorCodes.UNAVAILABLE, 'no_route_for_task');
}
