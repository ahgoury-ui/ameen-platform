/**
 * The start without an inventory. It is the only moment in which a model comes into service
 * unexamined, and a store that lost its inventory looks the same as a new one. So nothing is taken
 * over unless the operator says so, and never where the ledger knows of models already.
 */
import { platformScope } from '@ameen/kernel';
import { conflict } from './inventory.js';
import { record, stamp, type LifecycleDeps } from './trial.js';
import type { ModelEntry } from './types.js';

const PAGE = 1000;
const SERVER = { kind: 'system', id: 'server' } as const;

/** Whether the platform's ledger tells of models. Read only where there is no inventory. */
async function hadModels({ options: { ledger } }: LifecycleDeps): Promise<boolean> {
  for (let after = 0; ;) {
    const { records } = await ledger.read(platformScope(), { afterSequence: after, limit: PAGE });
    if (records.some(({ body }) => String((body as { readonly type?: unknown }).type).startsWith('models.'))) return true;
    const last = records.at(-1);
    if (!last || records.length < PAGE) return false;
    after = last.sequence;
  }
}

export async function begin(deps: LifecycleDeps): Promise<void> {
  const { inventory, options } = deps;
  if ((await inventory.read()) !== undefined) return;
  // An inventory that another node began meanwhile is there before its records are.
  if (options.firstStart !== 'empty' && (await hadModels(deps))) {
    if ((await inventory.read()) !== undefined) return;
    throw conflict('the ledger tells of models and the store has no inventory of them: it may be an old copy, and a model that was taken back must not serve again. Restore the store as a whole, or start once with MODEL_FIRST_START=empty and bring the models in again');
  }
  if (options.firstStart === 'refuse') throw conflict('this store has no inventory of models. At the first start of a new deployment, or of one that had none before, set MODEL_FIRST_START=adopt once to take the configured routes over as they are, or MODEL_FIRST_START=empty to have each examined first');
  const entries = (options.firstStart === 'adopt' ? options.routes : []).map((route): ModelEntry => ({ ...route, id: options.ids.next(), stage: 'adopted', since: stamp(deps), by: SERVER, reports: [], reason: 'in service when the inventory began' }));
  if (!(await inventory.begin(entries))) return;
  await options.ledger.appendPlatform(platformScope(), { type: 'models.inventory_begun', actor: SERVER, subject: 'models', data: { how: options.firstStart, routes: entries.length }, occurredAt: stamp(deps) });
  for (const entry of entries) await record(deps, 'models.adopted', SERVER, entry, { to: 'adopted' });
}
