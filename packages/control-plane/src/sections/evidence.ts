/** The table of frameworks, and signed packs of evidence for whoever checks a tenant from outside. */
import type { ControlPlaneDeps } from '../deps.js';
import { standingOf, type Framework } from '../evidence/frameworks.js';
import { createEvidencePacks, periodOf } from '../evidence/pack.js';
import { NONE, PAGE } from '../input.js';
import { Download, routes, type Route } from '../route.js';
import { notFound } from './identity.js';

export function evidenceRoutes(deps: ControlPlaneDeps): readonly Route[] {
  const { frameworks: { frameworks, controls }, clock } = deps;
  const packs = createEvidencePacks(deps);
  const found = (id: string | undefined): Framework => {
    const framework = frameworks.find((one) => one.id === id);
    if (!framework) throw notFound();
    return framework;
  };
  return routes('tenant', 'evidence', [
    {
      method: 'GET', path: '/evidence/frameworks', permission: ['audit.read'], writes: false, input: NONE, summary: 'The laws and standards the platform was laid beside: how many clauses it contributes to, how many are gaps, and how many were confirmed in the text itself. No statement that any is met.',
      run: async () => ({ items: frameworks.map((framework) => ((one) => ({ id: one.id, name: one.name, kind: one.kind, note: one.note, ...standingOf(framework) }))(framework)) }),
    },
    {
      method: 'GET', path: '/evidence/frameworks/:id', permission: ['audit.read'], writes: false, input: NONE, summary: 'One of them, clause by clause, with what contributes and what is missing.',
      async run({ params }) {
        const framework = found(params['id']);
        const used = new Set(framework.rows.flatMap((row) => row.controls));
        return { framework: { ...framework, ...standingOf(framework), rows: framework.rows }, controls: controls.filter(({ id }) => used.has(id)) };
      },
    },
    { method: 'GET', path: '/evidence/packs', permission: ['audit.read'], writes: false, input: PAGE, summary: 'The packs of evidence that were made of this tenant, newest first, each with its digest. The packs themselves are not kept.', run: async ({ scope, input }) => packs.list(scope, input.page()) },
    {
      method: 'POST', path: '/evidence/packs', permission: ['evidence.create'], writes: false, input: { framework: 'text', from: 'text', to: 'text' }, file: 'application/x-tar',
      summary: 'Makes a signed pack of evidence for one framework and the days from one to another, and gives it out as a file that is checked offline. Whom the tenant serves is masked in it. That it was made is on record before its end is given out.',
      async run({ scope, by, input }) {
        const { name, body } = packs.make({ scope, by, framework: found(input.text('framework')), period: periodOf(input.text('from'), input.text('to'), clock.now()) });
        return new Download(name, body);
      },
    },
  ]);
}
