/** The ledger, for whoever checks what was done. */
import type { LedgerRecord, LedgerScope } from '@ameen/trust';
import type { ControlPlaneDeps } from '../deps.js';
import { NONE, type Input } from '../input.js';
import { routes, type Route } from '../route.js';

/** A page of a ledger, newest first. */
export async function ledgerPage({ trust }: ControlPlaneDeps, scope: LedgerScope, input: Input): Promise<object> {
  const { limit } = input.page();
  const { bounds: { last, firstRetained } } = await trust.ledger.read(scope, { limit: 1 });
  const end = Math.min(last, (input.optionalInteger('before') ?? last + 1) - 1);
  const from = Math.max(end - limit, firstRetained - 1, 0);
  const records = end <= from ? [] : (await trust.ledger.read(scope, { afterSequence: from, limit: end - from })).records;
  return { items: [...records].reverse(), firstRetained, last, ...(from >= firstRetained && records.length > 0 ? { before: from + 1 } : {}) };
}

const LOOKED_THROUGH = 1000;

/** The receipts among the records, newest first. A page may be shorter than was asked for while there are more: how far one request looks is bounded. */
async function receiptPage({ trust }: ControlPlaneDeps, scope: LedgerScope, input: Input): Promise<object> {
  const { limit } = input.page();
  const { bounds: { last, firstRetained } } = await trust.ledger.read(scope, { limit: 1 });
  const items: LedgerRecord[] = [];
  let next = Math.min(last, (input.optionalInteger('before') ?? last + 1) - 1);
  const end = Math.max(firstRetained, next - LOOKED_THROUGH + 1);
  while (next >= end && items.length < limit) {
    const from = Math.max(end, next - 199);
    const { records } = await trust.ledger.read(scope, { afterSequence: from - 1, limit: next - from + 1 });
    for (const record of [...records].reverse()) {
      if (items.length === limit) break;
      next = record.sequence - 1;
      if (record.kind === 'receipt') items.push(record);
    }
    if (records.length === 0) break;
  }
  return { items, ...(next >= firstRetained ? { before: next + 1 } : {}) };
}

export function auditRoutes(deps: ControlPlaneDeps): readonly Route[] {
  return routes('tenant', 'audit', [
    { method: 'GET', path: '/audit', permission: ['audit.read'], writes: false, personal: { what: 'audit', clearWith: 'privacy.manage' }, input: { before: 'integer?', limit: 'integer?' }, summary: 'The ledger of this tenant, newest first.', run: async ({ scope, input }) => ledgerPage(deps, scope, input) },
    { method: 'GET', path: '/receipts', permission: ['audit.read'], writes: false, personal: { what: 'audit', clearWith: 'privacy.manage' }, input: { before: 'integer?', limit: 'integer?' }, summary: 'The signed receipts among the records of the ledger, newest first: what was asked of a system of the tenant, what the rules decided and what came of it.', run: async ({ scope, input }) => receiptPage(deps, scope, input) },
    { method: 'POST', path: '/audit/verify', permission: ['audit.read'], writes: false, input: NONE, summary: 'Checks every record, link and signature of the ledger as it is stored.', run: async ({ scope }) => ({ verification: await deps.trust.ledger.verify(scope) }) },
  ]);
}
