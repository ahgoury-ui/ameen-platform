/**
 * Host names of a tenant. A request that carries no credential is for the tenant its host name is
 * bound to, and for no tenant when the name is bound to none. A name belongs to at most one tenant.
 *
 * Binding a name is an act of the platform's operator, not of the tenant: this package cannot see
 * who owns a name, so a tenant that could bind any free name could take the address other tenants
 * are served at. Names the platform itself is served at are reserved and are bound to nobody.
 */
import { canonicalJson, tenantIdOf, type JsonObject, type ActorRef, type Principal, type TenantId, type TenantScope } from '@ameen/kernel';
import { conflict, invalid, iso, recordedChange, type IdentityDeps, type Outside } from './common.js';
import { actorOf, type Roles } from './roles.js';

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
  /** Binds a host name to the scope's tenant. Needs `platform.tenants.manage`. `conflict` when another tenant has it or the name is reserved. */
  bind(scope: TenantScope, host: string, by: Principal): Promise<string>;
  /** Releases a name the scope's tenant holds. Needs `tenant.manage`. A name that is another tenant's by now is left alone. */
  unbind(scope: TenantScope, host: string, by: Principal): Promise<boolean>;
  list(scope: TenantScope): Promise<readonly string[]>;
}

/** The digest of one binding of a name, `null` for none. A change names the one it was asked for. */
export type Binding = string | null;

export interface HostInternals extends Hosts {
  /** The tenant a host name is bound to. Called outside any tenant's flow. */
  tenantOf(host: unknown): Promise<TenantId | undefined>;
  /** The name as it is compared, or `validation_failed`. */
  check(host: unknown): string;
  /** `bind` and `unbind` for a change that two people approved. Not handed out of the package. */
  assign(scope: TenantScope, name: string, actor: ActorRef, over?: Binding): Promise<string>;
  release(scope: TenantScope, name: string, actor: ActorRef, over?: Binding): Promise<boolean>;
  /** Which binding of the name this tenant has now. Another one, made later, has another digest. */
  binding(scope: TenantScope, name: string): Promise<Binding>;
}

/** The reserved names as they are compared. An entry that starts with a dot reserves every name that ends with it. */
export function checkReservedHosts(entries: readonly string[]): (name: string) => boolean {
  const exact = new Set<string>();
  const suffixes: string[] = [];
  for (const entry of entries) {
    const name = normaliseHost(typeof entry === 'string' && entry.startsWith('.') ? entry.slice(1) : entry);
    if (name === undefined) throw invalid('a reserved host must be a DNS name, or a dot and a DNS name');
    exact.add(name);
    if (entry.startsWith('.')) suffixes.push(`.${name}`);
  }
  return (name) => exact.has(name) || suffixes.some((suffix) => name.endsWith(suffix));
}

/** The two writes of a binding: the directory of the platform, and the tenant's own note of it. */
function bindingsOf(deps: IdentityDeps, outside: Outside, reserved: (name: string) => boolean) {
  const ownerOf = (name: string): Promise<TenantId | undefined> => outside((platformScope) => deps.platform.directory.resolve(platformScope, HOST_KIND, name));
  const digest = (note: JsonObject | undefined): Binding => (note === undefined ? null : `sha-256:${deps.crypto.hash('sha-256', canonicalJson(note)).value}`);
  /** The tenant's own note of a binding, which must be the one the change was asked for. */
  const noteOf = async (scope: TenantScope, name: string, over: Binding | undefined): Promise<{ readonly version: number } | undefined> => {
    const note = await deps.storage.kv.get<JsonObject>(scope, HOSTS, name);
    if (over !== undefined && digest(note?.value) !== over) throw conflict('this name was bound or released since the change was asked for');
    return note;
  };
  const assign = async (scope: TenantScope, name: string, actor: ActorRef, over?: Binding): Promise<string> => {
    const tenantId = tenantIdOf(scope);
    const note = await noteOf(scope, name, over);
    await recordedChange(deps, scope, 'identity.host.bound', actor, `host:${name}`, { host: name }, async () => {
      if (reserved(name)) throw conflict('this host name is reserved for the platform');
      await outside((platformScope) => deps.platform.directory.bind(platformScope, HOST_KIND, name, tenantId));
      await deps.storage.kv.set(scope, HOSTS, name, { id: deps.crypto.randomToken(16), boundAt: iso(deps.clock.now()), boundBy: actor.id }, { ifVersion: note?.version ?? 0 });
    });
    return name;
  };
  const release = async (scope: TenantScope, name: string, actor: ActorRef, over?: Binding): Promise<boolean> => {
    const tenantId = tenantIdOf(scope);
    // Only the tenant that holds the name can release it.
    const note = await noteOf(scope, name, over);
    if (!note) return false;
    return recordedChange(deps, scope, 'identity.host.unbound', actor, `host:${name}`, { host: name }, async () => {
      // The tenant's own note may outlive its binding (an earlier release that failed half way).
      // The directory says whose the name is now: an entry of another tenant is not touched.
      if ((await ownerOf(name)) === tenantId) await outside((platformScope) => deps.platform.directory.unbind(platformScope, HOST_KIND, name));
      return deps.storage.kv.delete(scope, HOSTS, name, { ifVersion: note.version });
    });
  };
  return { ownerOf, digest, assign, release };
}

export function createHosts(deps: IdentityDeps, outside: Outside, roles: Pick<Roles, 'authorize'>, reservedHosts: readonly string[] = []): HostInternals {
  const reserved = checkReservedHosts(reservedHosts);
  const { ownerOf, digest, assign, release } = bindingsOf(deps, outside, reserved);
  const checked = (host: unknown): string => {
    const name = normaliseHost(host);
    if (name === undefined) throw invalid('host must be a DNS name');
    return name;
  };
  return {
    async bind(scope, host, by) {
      tenantIdOf(scope);
      const name = checked(host);
      await roles.authorize(scope, by, 'platform.tenants.manage');
      return assign(scope, name, actorOf(by));
    },
    async unbind(scope, host, by) {
      tenantIdOf(scope);
      const name = checked(host);
      await roles.authorize(scope, by, 'tenant.manage');
      return release(scope, name, actorOf(by));
    },
    check: checked,
    assign,
    release,
    binding: async (scope, name) => digest((await deps.storage.kv.get<JsonObject>(scope, HOSTS, name))?.value),
    async list(scope) {
      return (await deps.storage.kv.list(scope, HOSTS, { limit: 100 })).items.map((entry) => entry.key);
    },
    async tenantOf(host) {
      const name = normaliseHost(host);
      // A reserved name is nobody's, also when it was bound before it was reserved.
      return name === undefined || reserved(name) ? undefined : ownerOf(name);
    },
  };
}
