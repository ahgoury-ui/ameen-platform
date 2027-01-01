/** What the operator sees of trials and does about them. No address is in any answer. */
import type { JsonObject } from '@ameen/kernel';
import { actorOf, type ControlPlaneDeps } from '../deps.js';
import { NONE, invalid } from '../input.js';
import type { Route } from '../route.js';
import type { Tenants } from '../platform/tenants.js';
import type { TrialsAnd } from './index.js';
import { SIGN_UP_OPEN, type Opening } from './opening.js';

const see = { method: 'GET', permission: ['platform.tenants.read'], writes: false } as const;
const manage = { method: 'POST', permission: ['platform.tenants.manage'], writes: true } as const;

export function trialRoutes({ signUp, policy }: ControlPlaneDeps, { trials, opening, tenants }: { readonly trials: TrialsAnd; readonly opening: Opening; readonly tenants: Tenants }): Omit<Route, 'level' | 'section'>[] {
  const { book } = trials;
  return [
    {
      ...see, path: '/platform/trials', input: NONE, summary: 'Whether anybody can sign up for a trial, the limits, and the trials there are, newest first. No address is in it.',
      async run() {
        const [held, { names, made }, all] = [await book.opened.read(), await book.places.read(), await book.records.all()];
        const { settings } = signUp ?? {};
        return {
          signUp: { configured: signUp !== undefined, open: signUp !== undefined && held?.value.open === true, plan: held?.value.open ? held.value.plan : null, limits: settings ? { ...settings, models: undefined } : null, mail: signUp?.mail.name ?? null, places: Object.keys(names).length, today: made },
          items: all.map(({ id, record: { state, pack, locale, plan, madeAt, endsAt, warned, ending } }) => ({ id, state, pack, locale, plan: plan.id === '' ? null : plan, madeAt, endsAt, warned: warned === true, ...(ending ? { why: ending.why } : {}) })).sort((a, b) => b.madeAt.localeCompare(a.madeAt)),
        };
      },
    },
    {
      ...manage, path: '/platform/trials/sign-up', input: { plan: 'text', version: 'integer', reason: 'reason' }, summary: 'Asks to let anybody sign up for a trial, each with this version of a plan, which has to stop conversations or turns. A second person decides.',
      async run({ scope, by, input }) {
        const payload = await opening.wanted({ id: input.text('plan'), version: input.integer('version') });
        return { change: await policy.approvals.submit(scope, { kind: SIGN_UP_OPEN, payload, reason: input.text('reason'), maker: by }) };
      },
    },
    { ...manage, path: '/platform/trials/sign-up/close', input: { reason: 'reason' }, summary: 'Closes sign-up at once. One person may, because it must not wait. Trials that are there go on until they end.', run: async ({ by, input }) => ({ closed: await opening.close(by, input.text('reason')).then(() => true) }) },
    {
      ...manage, writes: false, path: '/platform/trials/find', input: { address: 'text' }, summary: 'The trial of an address, for somebody who asks what is kept of them. It is on record, without the address.',
      async run({ by, input }) {
        const address = input.text('address').trim();
        if (address.length > 254 || !address.includes('@')) throw invalid('this is not an address');
        const id = (await book.addresses.get(await book.whoIs(address)))?.value.id ?? null;
        await tenants.record('platform.trial.looked_for', by, 'sign-up:trials', { trial: id });
        return { trial: id };
      },
    },
    {
      ...manage, path: '/platform/trials/:id/end', input: { reason: 'reason' }, summary: 'Ends a trial at once: it goes out of service, and a quarter of an hour later everything in it is erased.',
      async run({ by, params, input }) {
        const id = params['id'] as string;
        await trials.end(id, { why: 'operator', by: actorOf(by), said: input.text('reason') });
        return { ending: id } satisfies JsonObject;
      },
    },
  ];
}
