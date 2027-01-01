/** Whether anybody can sign up at all. Two people open it and name the plan that bounds what a trial may use; one closes it, at once. */
import { isoTimestamp, type JsonObject, type Principal } from '@ameen/kernel';
import type { ChangeKind } from '@ameen/policy';
import { actorOf, type ControlPlaneDeps } from '../deps.js';
import { invalid } from '../input.js';
import { only } from '../kinds.js';
import type { PlanVersion } from '../metering/plans.js';
import { TWO, conflict, type PlatformKinds } from '../platform/kinds.js';
import type { Catalogue } from '../platform/plans.js';
import type { Tenants } from '../platform/tenants.js';
import { isConflict, type Book, type Switch } from './records.js';

export const SIGN_UP_OPEN = 'platform.sign_up.open';
export const SIGN_UP_CLOSED = 'platform.sign_up.closed';

/** What a trial asks of the assistant has to come to an end by the plan, and not only be charged for. */
export const bounds = ({ measures }: PlanVersion): boolean => measures['turns']?.above === 'stop' || measures['conversations']?.above === 'stop';

interface Wanted extends Pick<Switch, 'plan'> {
  /** The state it was asked over: closed by somebody meanwhile, it stays closed. */
  readonly over: number;
}
function read(payload: JsonObject): Wanted {
  only(payload, 'plan', 'over');
  const plan = payload['plan'] as JsonObject | null;
  if (typeof plan !== 'object' || plan === null || Object.keys(plan).length !== 2 || typeof plan['id'] !== 'string' || !Number.isSafeInteger(plan['version']) || !Number.isSafeInteger(payload['over'])) throw invalid('this is not a change of this kind');
  return { plan: { id: plan['id'], version: plan['version'] as number }, over: payload['over'] as number };
}

export interface Opening {
  readonly kind: ChangeKind;
  readonly contents: PlatformKinds['contents'];
  /** What a request to open with this plan holds. */
  wanted(plan: Switch['plan']): Promise<JsonObject>;
  close(by: Principal, reason: string): Promise<void>;
}

export function createOpening({ signUp, clock }: Pick<ControlPlaneDeps, 'signUp' | 'clock'>, { book, catalogue, tenants }: { readonly book: Book; readonly catalogue: Catalogue; readonly tenants: Tenants }): Opening {
  const check = async ({ plan, over }: Wanted): Promise<PlanVersion> => {
    if (!signUp) throw conflict('the operator settings of this deployment name no sign-up');
    const found = await catalogue.get(plan.id, plan.version);
    if (!found) throw conflict('there is no such version of a plan');
    if (!bounds(found)) throw conflict('a plan for trials stops conversations or turns when what it includes is used up');
    if (((await book.opened.read())?.version ?? 0) !== over) throw conflict('sign-up was opened or closed since this was asked for');
    return found;
  };
  return {
    kind: {
      kind: SIGN_UP_OPEN, ...TWO,
      subjectOf: (payload) => (({ plan: { id, version } }) => `sign-up:${id}/v${version}`)(read(payload)),
      permits: async (_scope, _who, payload) => void (await check(read(payload))),
      async apply(_scope, { id: changeId, payload }) {
        const wanted = read(payload);
        const now = (await book.opened.read())?.value;
        // Carried out again after it was interrupted: it is written already.
        if (now?.changeId === changeId && now.open) return;
        await check(wanted);
        await book.opened.write({ open: true, plan: wanted.plan, changeId }, wanted.over);
      },
    },
    contents: { [SIGN_UP_OPEN]: { reads: ['platform.tenants.read'], look: async (payload) => {
      const { plan, over } = read(payload);
      const held = await book.opened.read();
      return { current: held ? { open: held.value.open, plan: held.value.plan } : null, wanted: { open: true, plan: ((await catalogue.get(plan.id, plan.version)) ?? null) as unknown as JsonObject | null }, ...((held?.version ?? 0) === over ? {} : { outdated: true as const }) };
    } } },
    wanted: async (plan) => ({ plan: { ...plan }, over: (await book.opened.read())?.version ?? 0 }),
    async close(by, reason) {
      // Whoever opens it in the same moment does not win over somebody who closes it.
      for (;;) {
        const held = await book.opened.read();
        // Written also where it is closed: what was asked for before this does not open it any more.
        try {
          await book.opened.write({ open: false, plan: held?.value.plan ?? { id: '', version: 0 }, changeId: `closed:${isoTimestamp(clock)}`, closed: { by: actorOf(by), reason } }, held?.version ?? 0);
          break;
        } catch (error) {
          if (!isConflict(error)) throw error;
        }
      }
      await tenants.record(SIGN_UP_CLOSED, by, 'sign-up:trials', { reason });
    },
  };
}
