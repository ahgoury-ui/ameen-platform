/**
 * Which model serves a call. It follows from the inventory and from the conversation alone, so
 * that every node says the same for the same conversation, and a conversation keeps its model: the
 * share is taken by a digest of its key, and only those that began after the canary did are in it.
 */
import type { CryptoRegistry, ModelSession } from '@ameen/kernel';
import type { SampleArm } from '@ameen/model-gateway';
import type { ModelEntry, ModelStage } from './types.js';

export const IN_SERVICE: readonly ModelStage[] = ['adopted', 'promoted'];
const inService = ({ stage }: ModelEntry): boolean => IN_SERVICE.includes(stage);

/** Where a conversation falls between 0 and 1, for one rollout. For the next it falls elsewhere. */
export function placeOf(crypto: Pick<CryptoRegistry, 'hash'>, rollout: string, tenant: string, key: string): number {
  return Buffer.from(crypto.hash('sha-256', JSON.stringify([rollout, tenant, key])).value, 'base64url').readUIntBE(0, 6) / 2 ** 48;
}

/** Whether a conversation is served by the new model, is one of as many it is compared with, or neither. */
export function armOf(crypto: Pick<CryptoRegistry, 'hash'>, { id, canaryAt, settings }: ModelEntry, tenant: string, session: ModelSession | undefined): 'canary' | 'control' | undefined {
  if (canaryAt === undefined || !settings || !session || !(session.startedAt >= canaryAt)) return undefined;
  const place = placeOf(crypto, id, tenant, session.key);
  const { share } = settings.canary;
  return place < share ? 'canary' : place < 2 * share ? 'control' : undefined;
}

export interface Decision {
  /** Routes in service, the first choice first. */
  serving(routes: readonly string[]): readonly string[];
  readonly entry?: ModelEntry;
  readonly arm?: SampleArm;
  readonly route?: string;
  readonly beside?: string;
}

export interface Asked {
  readonly tenant: string;
  readonly session: ModelSession | undefined;
  /** The routes of this node by the fingerprints they have now. */
  readonly routes: ReadonlyMap<string, string>;
  /** Whether the packs of the tenant are the ones the model was examined with. */
  readonly covered: (entry: ModelEntry) => boolean;
}

export function decide(crypto: Pick<CryptoRegistry, 'hash'>, entries: readonly ModelEntry[], { tenant, session, routes, covered }: Asked): Decision {
  const routeOf = (fingerprint: string | undefined): string | undefined => [...routes].find(([, own]) => own === fingerprint)?.[0];
  const known = new Set(entries.filter(inService).map(({ fingerprint }) => fingerprint));
  const trial = entries.find(({ stage }) => stage === 'shadow' || stage === 'canary');
  const [route, beside] = [routeOf(trial?.fingerprint), routeOf(trial?.replaces)];
  const usable = trial !== undefined && route !== undefined && beside !== undefined && known.has(trial.replaces ?? '') && covered(trial);
  const arm: SampleArm | undefined = !usable || !trial ? undefined : trial.stage === 'canary' ? armOf(crypto, trial, tenant, session) : session && placeOf(crypto, trial.id, tenant, session.key) < (trial.settings?.shadow.share ?? 0) ? 'shadow' : undefined;
  /** Whether a promoted model goes first in this conversation: in every one that began since, and in those it served as a canary. */
  const first = (entry: ModelEntry): boolean => session === undefined || session.startedAt >= (entry.promotedAt ?? 0) || armOf(crypto, entry, tenant, session) === 'canary';
  const serving = (asked: readonly string[]): readonly string[] => {
    const list = asked.filter((id) => known.has(routes.get(id) ?? ''));
    const put = (id: string, by: string, before: boolean): void => {
      const own = list.indexOf(id);
      if (own >= 0) list.splice(own, 1);
      list.splice(list.indexOf(by) + (before ? 0 : 1), 0, id);
    };
    for (const entry of entries.filter(({ stage }) => stage === 'promoted')) {
      const [id, by] = [routeOf(entry.fingerprint), routeOf(entry.replaces)];
      if (id !== undefined && by !== undefined && list.includes(id) && list.includes(by)) put(id, by, first(entry));
    }
    // Only where the model it is to replace would have served: a trial opens no new kind of work.
    if (arm === 'canary' && route !== undefined && beside !== undefined && asked.includes(route) && list.includes(beside)) put(route, beside, true);
    return list;
  };
  return { serving, ...(trial && arm ? { entry: trial, arm } : {}), ...(route === undefined ? {} : { route }), ...(beside === undefined ? {} : { beside }) };
}
