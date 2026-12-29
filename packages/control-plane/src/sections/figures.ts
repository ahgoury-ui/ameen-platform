/** What models cost and how conversations went, by the day. Counts only: no text, no customer and no conversation is in them. */
import type { ControlPlaneDeps } from '../deps.js';
import type { Figures } from '../figures/index.js';
import { invalid, type Input } from '../input.js';
import { evaluationsRoute } from '../model-evidence.js';
import { routes, type Route } from '../route.js';

const MOST_DAYS = 90;

function daysOf(input: Input): number {
  const days = input.optionalInteger('days') ?? 30;
  if (days < 1 || days > MOST_DAYS) throw invalid(`days is a whole number from 1 to ${MOST_DAYS}`);
  return days;
}

export function figureRoutes(deps: ControlPlaneDeps, figures: Figures): readonly Route[] {
  return [
    ...routes('tenant', 'usage', [
      { method: 'GET', path: '/costs', permission: ['usage.read'], writes: false, input: { days: 'integer?' }, summary: 'Tokens and cost of the calls to models by day, by model and by kind of channel, beside the budget. Counted from the tenant\'s own records.', run: async ({ scope, input }) => figures.costs(scope, daysOf(input)) },
    ]),
    ...routes('tenant', 'quality', [
      { method: 'GET', path: '/quality', permission: ['conversations.read'], writes: false, input: { days: 'integer?' }, summary: 'How messages of customers ended by day, how many drafted answers the platform\'s own check held back, and how many attacks were blocked. Counts only, from the tenant\'s own ledger.', run: async ({ scope, input }) => figures.quality(scope, daysOf(input)) },
      evaluationsRoute(deps),
    ]),
  ];
}
