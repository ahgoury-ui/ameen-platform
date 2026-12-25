/** The configuration of a tenant as one file: taken out, compared, put into force with a second person, and taken back. */
import type { Bundles } from '../bundle/import.js';
import { IMPORT_KIND } from '../bundle/import.js';
import type { ControlPlaneDeps } from '../deps.js';
import { NONE, PAGE } from '../input.js';
import { routes, type Route } from '../route.js';
import { notFound } from './identity.js';

export function configurationRoutes({ policy: { approvals } }: ControlPlaneDeps, bundles: Bundles): readonly Route[] {
  return routes('tenant', 'configuration', [
    // Not a change, and still recorded; it names who holds which role, so it is for whoever runs the tenant.
    { method: 'POST', path: '/bundle/export', permission: ['tenant.manage'], writes: true, input: NONE, summary: 'The configuration of this tenant as a signed bundle. No secret, no key, no customer\'s data and no conversation is in it.', run: async ({ scope, by }) => ({ bundle: await bundles.export(scope, by) }) },
    { method: 'POST', path: '/bundle', permission: ['config.propose'], writes: true, large: true, input: { bundle: 'json' }, summary: 'Checks a bundle and keeps it. It changes nothing yet.', run: async ({ scope, by, input }) => ({ digest: await bundles.take(scope, input.json('bundle'), by) }) },
    {
      method: 'POST', path: '/bundle/compare', permission: ['config.propose', 'config.approve'], writes: false, input: { digest: 'text' }, summary: 'What a bundle would change, part by part. The content of a part is shown to whoever may change or approve it.',
      async run({ scope, input, holds }) {
        const parts = new Map(bundles.parts.map((part) => [part.name, part]));
        const found = await bundles.compare(scope, input.text('digest'));
        return { items: found.map((one) => ((part) => (part === undefined || holds(part.maker) || holds(part.checker) ? one : { part: one.part }))(parts.get(one.part))) };
      },
    },
    { method: 'POST', path: '/bundle/changes', permission: ['config.propose'], writes: true, input: { digest: 'text', reason: 'reason' }, summary: 'Asks for a bundle to be put into force. Whoever asks and whoever approves must each hold what every part of it needs.', run: async ({ scope, by, input }) => ({ change: await approvals.submit(scope, { kind: IMPORT_KIND, payload: await bundles.payload(scope, input.text('digest')), reason: input.text('reason'), maker: by }) }) },
    { method: 'GET', path: '/bundle/history', permission: ['config.read'], writes: false, input: PAGE, summary: 'The bundles that were put into force, newest first.', run: async ({ scope, input }) => bundles.history(scope, input.page()) },
    {
      method: 'POST', path: '/bundle/rollback', permission: ['config.propose'], writes: true, input: { reason: 'reason' }, summary: 'Asks for what was in force before the latest bundle. A second person decides, as for any change.',
      async run({ scope, by, input }) {
        const digest = await bundles.previous(scope);
        if (digest === undefined) throw notFound();
        return { change: await approvals.submit(scope, { kind: IMPORT_KIND, payload: await bundles.payload(scope, digest), reason: input.text('reason'), maker: by }) };
      },
    },
  ]);
}
