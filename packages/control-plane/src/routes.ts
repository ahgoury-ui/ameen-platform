/**
 * The one table of endpoints. How a request is served, how the API is described and which roles the
 * tests try all come from here, so that there is no endpoint outside it and none without a permission.
 */
import type { Bundles } from './bundle/import.js';
import type { Connecting } from './connect/service.js';
import type { ControlPlaneDeps } from './deps.js';
import { tenantModelRoutes } from './model-evidence.js';
import type { Effects } from './effects/index.js';
import type { Figures } from './figures/index.js';
import type { PlatformKinds } from './platform/kinds.js';
import { platformRoutes } from './platform/routes.js';
import type { TenantUsage } from './metering/usage.js';
import type { Tenants } from './platform/tenants.js';
import type { Route } from './route.js';
import type { TrialsAnd } from './trials/index.js';
import type { Opening } from './trials/opening.js';
import { channelRoutes } from './sections/channels.js';
import { caseRoutes } from './sections/cases.js';
import { auditRoutes } from './sections/audit.js';
import { configurationRoutes } from './sections/configuration.js';
import { connectRoutes } from './sections/connect.js';
import { contentRoutes } from './sections/content.js';
import { leavingRoutes } from './sections/evidence.js';
import { figureRoutes } from './sections/figures.js';
import { governanceRoutes } from './sections/governance.js';
import { identityRoutes } from './sections/identity.js';
import { knowledgeRoutes } from './sections/knowledge.js';
import { peopleRoutes } from './sections/people.js';
import { securityExportRoutes } from './sections/security-export.js';
import { tenantRoutes } from './sections/tenant.js';
import { planRoutes } from './sections/plan.js';
import { workflowRoutes } from './sections/workflows.js';

export function tableOf(deps: ControlPlaneDeps, parts: { readonly tenants: Tenants; readonly bundles: Bundles; readonly platformKinds: PlatformKinds; readonly connecting: Connecting; readonly figures: Figures; readonly effects: Effects; readonly usage: TenantUsage; readonly trials: TrialsAnd; readonly opening: Opening }): readonly Route[] {
  return Object.freeze([
    ...tenantRoutes(deps), ...identityRoutes(deps), ...contentRoutes(deps), ...governanceRoutes(deps, parts), ...figureRoutes(deps, parts.figures), ...planRoutes(parts.usage), ...peopleRoutes(deps), ...workflowRoutes(deps), ...caseRoutes(deps), ...channelRoutes(deps), ...tenantModelRoutes(deps), ...auditRoutes(deps), ...leavingRoutes(deps, parts.bundles), ...securityExportRoutes(deps), ...configurationRoutes(deps, parts.bundles), ...connectRoutes(parts.connecting), ...knowledgeRoutes(deps),
    ...platformRoutes(deps, parts),
  ]);
}

export interface Found {
  readonly route: Route;
  readonly params: Readonly<Record<string, string>>;
}

// Some ids are random and may begin with any of these, but never with a dot.
const ID = /^[A-Za-z0-9_-][A-Za-z0-9._@:-]{0,127}$/;

/** The route of a path, or whether the path exists with another method. */
export function createMatcher(table: readonly Route[]): (level: Route['level'], method: string, path: string) => Found | 'other_method' | undefined {
  const known = table.map((route) => ({ route, parts: route.path.split('/') }));
  const fits = (pattern: readonly string[], given: readonly string[]): Record<string, string> | undefined => {
    if (pattern.length !== given.length) return undefined;
    const params: Record<string, string> = {};
    for (const [index, part] of pattern.entries()) {
      const value = given[index] as string;
      if (!part.startsWith(':')) {
        if (part !== value) return undefined;
      } else if (ID.test(value)) params[part.slice(1)] = value;
      else return undefined;
    }
    return params;
  };
  return (level, method, path) => {
    const given = path.split('/');
    let other = false;
    // A part that is written out goes before one that is given: `/policies/changes` is never the rule set named `changes`.
    const found = known.flatMap(({ route, parts }) => ((params) => (params && route.level === level ? [{ route, params }] : []))(fits(parts, given))).sort((a, b) => Object.keys(a.params).length - Object.keys(b.params).length);
    for (const one of found) {
      if (one.route.method === method) return one;
      other = true;
    }
    return other ? 'other_method' : undefined;
  };
}
