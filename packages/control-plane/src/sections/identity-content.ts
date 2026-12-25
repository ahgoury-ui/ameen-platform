/** What a change of who may sign in, or of where a tenant is found, would make of what there is now. */
import { HOST_ASSIGN, ISSUER_CHANGE, type Identity } from '@ameen/identity';
import type { JsonObject, JsonValue, TenantScope } from '@ameen/kernel';

export interface SeenChange {
  readonly wanted: unknown;
  readonly current: unknown;
  /** Set when what there is now is not what the change was asked over: it cannot be carried out any more. */
  readonly outdated?: true;
}

/** Call in the tenant's flow. */
export async function identityContent({ issuers, hosts, changes }: Identity, scope: TenantScope, kind: string, payload: JsonObject): Promise<SeenChange> {
  const seen = (wanted: JsonValue, current: unknown, replaces: JsonValue | undefined): SeenChange => ({ wanted, current, ...(replaces === payload['replaces'] ? {} : { outdated: true as const }) });
  if (kind === ISSUER_CHANGE) {
    const { action, config = null } = payload;
    const issuer = String(action === 'set' ? (config as JsonObject)['issuer'] : payload['issuer']);
    const current = (await issuers.list(scope)).find((one) => one.issuer === issuer) ?? null;
    return seen(action === 'set' ? config : null, current, (await changes.issuer(scope, { remove: issuer }))['replaces']);
  }
  const host = String(payload['host']);
  const [bound, now] = [(await hosts.list(scope)).includes(host), await changes.host(scope, { action: 'assign', host })];
  return seen(kind === HOST_ASSIGN || payload['action'] === 'bind' ? { host } : null, bound ? { host } : null, now['replaces']);
}
