/** What the tenant has used, by what plan it is charged, and how its invoices stand. Its own, from its own records; there is no field for another tenant. */
import { NONE } from '../input.js';
import type { TenantUsage } from '../metering/usage.js';
import { routes, type Route } from '../route.js';

export function planRoutes(usage: Pick<TenantUsage, 'now' | 'periods'>): readonly Route[] {
  return routes('tenant', 'plan', [
    { method: 'GET', path: '/plan', permission: ['usage.read'], writes: false, input: NONE, summary: 'The plan of the tenant, what was used in the month that runs, how near each limit is, and what that would come to. Counted from the tenant\'s own signed ledger. Without a plan nothing is limited or charged.', run: async ({ scope }) => usage.now(scope) },
    { method: 'GET', path: '/plan/periods', permission: ['usage.read'], writes: false, input: NONE, summary: 'The closed months, newest first: the figures as they were signed, the lines the plan makes of them, and how each invoice stands.', run: async ({ scope }) => usage.periods(scope) },
  ]);
}
