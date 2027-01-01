/** The ledger, for whoever checks what was done. */
import type { LedgerRecord, LedgerScope } from '@ameen/trust';
import type { ControlPlaneDeps } from '../deps.js';
import { NONE, type Input } from '../input.js';
import { routes, type Route } from '../route.js';

/** How many numbers one request looks through. A ledger with a gap holds fewer records than that. */
const LOOKED_THROUGH = 1000;
const AT_ONCE = 200;

/**
 * The newest records that are wanted, from the number before `before` downwards, and the number to go on before.
 * The ledger is read by numbers, and a ledger with a gap that a recovery accepted holds fewer records than numbers:
 * asked for the numbers of a stretch, it also gives what stands above them. Those are left out, and after each
 * stretch the next one begins below it, whether it held anything or not: so no record is shown twice, and the pages end.
 */
async function newest({ trust }: ControlPlaneDeps, scope: LedgerScope, input: Input, wanted: (record: LedgerRecord) => boolean): Promise<{ readonly items: LedgerRecord[]; readonly before?: number; readonly firstRetained: number; readonly last: number }> {
  const { limit } = input.page();
  const { bounds: { last, firstRetained } } = await trust.ledger.read(scope, { limit: 1 });
  const items: LedgerRecord[] = [];
  let next = Math.min(last, (input.optionalInteger('before') ?? last + 1) - 1);
  const floor = Math.max(firstRetained, next - LOOKED_THROUGH + 1, 1);
  while (next >= floor && items.length < limit) {
    const from = Math.max(floor, next - AT_ONCE + 1);
    const { records } = await trust.ledger.read(scope, { afterSequence: from - 1, limit: next - from + 1 });
    const stretch = records.filter(({ sequence }) => sequence >= from && sequence <= next).reverse();
    next = from - 1;
    for (const record of stretch) {
      if (items.length === limit) {
        next = record.sequence;
        break;
      }
      if (wanted(record)) items.push(record);
    }
  }
  return { items, firstRetained, last, ...(next >= firstRetained && next >= 1 ? { before: next + 1 } : {}) };
}

/** A page of a ledger, newest first. A page may be shorter than was asked for, or empty, while there are more: how far one request looks is bounded. */
export async function ledgerPage(deps: ControlPlaneDeps, scope: LedgerScope, input: Input): Promise<object> {
  return newest(deps, scope, input, () => true);
}

/** The receipts among the records, newest first. A page may be shorter than was asked for while there are more: how far one request looks is bounded. */
async function receiptPage(deps: ControlPlaneDeps, scope: LedgerScope, input: Input): Promise<object> {
  const { items, before } = await newest(deps, scope, input, ({ kind }) => kind === 'receipt');
  return { items, ...(before === undefined ? {} : { before }) };
}

export function auditRoutes(deps: ControlPlaneDeps): readonly Route[] {
  return routes('tenant', 'audit', [
    { method: 'GET', path: '/audit', permission: ['audit.read'], writes: false, personal: { what: 'audit', clearWith: 'privacy.manage' }, input: { before: 'integer?', limit: 'integer?' }, summary: 'The ledger of this tenant, newest first.', run: async ({ scope, input }) => ledgerPage(deps, scope, input) },
    { method: 'GET', path: '/receipts', permission: ['audit.read'], writes: false, personal: { what: 'audit', clearWith: 'privacy.manage' }, input: { before: 'integer?', limit: 'integer?' }, summary: 'The signed receipts among the records of the ledger, newest first: what was asked of a system of the tenant, what the rules decided and what came of it.', run: async ({ scope, input }) => receiptPage(deps, scope, input) },
    { method: 'POST', path: '/audit/verify', permission: ['audit.read'], writes: false, trial: true, input: NONE, summary: 'Checks every record, link and signature of the ledger as it is stored.', run: async ({ scope }) => ({ verification: await deps.trust.ledger.verify(scope) }) },
  ]);
}
