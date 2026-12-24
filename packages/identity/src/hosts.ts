/**
 * Host names of a tenant. A request that carries no credential is for the tenant its host name is
 * bound to, and for no tenant when the name is bound to none. A name belongs to at most one tenant.
 */
import { tenantIdOf, type ActorRef, type TenantId, type TenantScope } from '@ameen/kernel';
import { invalid, iso, recordedChange, type IdentityDeps, type Outside } from './common.js';

export const HOSTS = 'identity.hosts';
export const HOST_KIND = 'host';
const LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

/**
 * A host name as it is compared: lowercase, without a port and without the final dot.
 * `undefined` for anything that is not a plain DNS name: an address in brackets, a name with other
 * characters, an empty label. What `Host` says is the caller's word, so it is read strictly.
 */
export function normaliseHost(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length === 0 || value.length > 262) return undefined;
  const port = /:(\d{1,5})$/.exec(value);
  let name = (port ? value.slice(0, port.index) : value).toLowerCase();
  if (name.endsWith('.')) name = name.slice(0, -1);
  if (name.length === 0 || name.length > 253) return undefined;
  return name.split('.').every((label) => LABEL.test(label)) ? name : undefined;
}

export interface Hosts {
  /** Binds a host name to the scope's tenant. `conflict` when another tenant has it. */
  bind(scope: TenantScope, host: string, actor: ActorRef): Promise<string>;
  unbind(scope: TenantScope, host: string, actor: ActorRef): Promise<boolean>;
  list(scope: TenantScope): Promise<readonly string[]>;
}

export interface HostInternals extends Hosts {
  /** The tenant a host name is bound to. Called outside any tenant's flow. */
  tenantOf(host: unknown): Promise<TenantId | undefined>;
}

export function createHosts(deps: IdentityDeps, outside: Outside): HostInternals {
  const checked = (host: string): string => {
    const name = normaliseHost(host);
    if (name === undefined) throw invalid('host must be a DNS name');
    return name;
  };
  return {
    async bind(scope, host, actor) {
      const tenantId = tenantIdOf(scope);
      const name = checked(host);
      await recordedChange(deps, scope, 'identity.host.bound', actor, `host:${name}`, { host: name }, async () => {
        await outside((platformScope) => deps.platform.directory.bind(platformScope, HOST_KIND, name, tenantId));
        await deps.storage.kv.set(scope, HOSTS, name, { boundAt: iso(deps.clock.now()), boundBy: actor.id });
      });
      return name;
    },
    async unbind(scope, host, actor) {
      const name = checked(host);
      // Only the tenant that holds the name can release it.
      if (!(await deps.storage.kv.get(scope, HOSTS, name))) return false;
      return recordedChange(deps, scope, 'identity.host.unbound', actor, `host:${name}`, { host: name }, async () => {
        await outside((platformScope) => deps.platform.directory.unbind(platformScope, HOST_KIND, name));
        return deps.storage.kv.delete(scope, HOSTS, name);
      });
    },
    async list(scope) {
      return (await deps.storage.kv.list(scope, HOSTS, { limit: 100 })).items.map((entry) => entry.key);
    },
    async tenantOf(host) {
      const name = normaliseHost(host);
      return name === undefined ? undefined : outside((platformScope) => deps.platform.directory.resolve(platformScope, HOST_KIND, name));
    },
  };
}
