/** Runs of workflows: which there are, what each waits for, and what staff may do about one. Nobody skips a step of it or changes a value. Decision 0122. */
import type { ControlPlaneDeps } from '../deps.js';
import { NONE, PAGE } from '../input.js';
import { routes, type Call, type Route } from '../route.js';

const RUNS = { what: 'workflow-runs', clearWith: 'actions.confirm' } as const;
const id = ({ params }: Call): string => params['id'] as string;

export function workflowRoutes({ runtime: { runs } }: ControlPlaneDeps): readonly Route[] {
  return routes('tenant', 'workflows', [
    {
      method: 'GET', path: '/workflow-runs', permission: ['conversations.read', 'conversations.handle', 'actions.confirm', 'audit.read'], writes: false, personal: RUNS, input: { ...PAGE, waitsFor: 'text?' }, summary: 'Runs of workflows, newest first, or those that wait for one thing (`approval`, `event`, `time`, `customer`, `second`, `outcome`), the longest waiting first.',
      run: async ({ scope, input }) => runs.list(scope, { ...input.page(), ...(input.has('waitsFor') ? { waitsFor: input.text('waitsFor') } : {}) }),
    },
    { method: 'GET', path: '/workflow-runs/:id', permission: ['conversations.read', 'conversations.handle', 'actions.confirm', 'audit.read'], writes: false, personal: RUNS, input: NONE, summary: 'One run: its steps, what it waits for, its values and its receipts. For an approval, the action with its values and the digest that goes with the decision.', run: async (call) => ({ run: await runs.get(call.scope, id(call)) }) },
    {
      method: 'POST', path: '/workflow-runs/:id/decision', permission: ['actions.confirm'], writes: true, input: { accepted: 'flag', digest: 'text' }, summary: 'Approves or refuses what a run waits for. Never by anyone the run counts as, and not twice by the same person in one run.',
      async run(call) {
        await runs.decide(call.scope, id(call), { principal: call.by, accepted: call.input.flag('accepted'), digest: call.input.text('digest') });
        return { decided: true };
      },
    },
    {
      method: 'POST', path: '/workflow-runs/:id/event', permission: ['conversations.handle'], writes: true, input: { event: 'text' }, summary: 'Reports that something happened that the workflow waits for, or will.',
      async run(call) {
        await runs.report(call.scope, id(call), { principal: call.by, event: call.input.text('event') });
        return { reported: true };
      },
    },
    {
      method: 'POST', path: '/workflow-runs/:id/end', permission: ['conversations.handle'], writes: true, input: { reason: 'reason' }, summary: 'Ends a run. What was carried out stays as it is.',
      async run(call) {
        await runs.end(call.scope, id(call), { principal: call.by, reason: call.input.text('reason') });
        return { ended: true };
      },
    },
  ]);
}
