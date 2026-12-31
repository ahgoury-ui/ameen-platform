/**
 * Every part of a tenant's configuration that a bundle holds. Each is changed through the module it
 * belongs to, with that module's own checks and records; none is written into the store from here.
 * The order is the order of application: what can fail for a reason outside the platform comes
 * first, and who may do what comes last.
 */
import { HOST_ASSIGN, HOST_CHANGE, ISSUER_CHANGE, type IdentityChangeKind, type RoleAssignment } from '@ameen/identity';
import type { Registry } from '@ameen/action-gateway';
import { ErrorCodes, PlatformError, type JsonObject, type JsonValue, type LocalizedText, type Principal, type TenantScope } from '@ameen/kernel';
import type { TenantModelSettings } from '@ameen/model-gateway';
import { loadRuleSet } from '@ameen/policy';
import { allOf, type ControlPlaneDeps } from '../deps.js';
import { invalid } from '../input.js';
import { checkRetention } from '../kinds.js';
import { asJson } from './format.js';
import { knowledgePart } from '../knowledge/part.js';
import { carryOut, differences, listOf, same, type Acting, type Part, type PartOf } from './part.js';

const byText = (key: (item: JsonObject) => string) => (a: JsonObject, b: JsonObject): number => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0);
const text = (value: unknown): string => String(value);
const listed = <T extends object>(items: readonly T[], key: (item: JsonObject) => string): JsonValue => items.map((item) => asJson(item)).sort(byText(key));
const conflict = (detail: string): PlatformError => new PlatformError(ErrorCodes.CONFLICT, `control plane: ${detail}`);

function identityKind({ identity }: ControlPlaneDeps, name: string): IdentityChangeKind {
  const kind = identity.changes.kinds.find((one) => one.kind === name);
  if (!kind) throw new PlatformError(ErrorCodes.INTERNAL, 'control plane: a kind of change is missing');
  return kind;
}

const hosts: PartOf = (deps) => ({
  name: 'hosts', maker: 'tenant.manage', checker: 'identity.manage', reader: 'identity.read',
  collect: async (scope) => [...(await deps.identity.hosts.list(scope))].sort(),
  async apply(acting, wanted, current) {
    const [want, have] = [wanted as string[], current as string[]];
    const [change, payloadOf] = [identityKind(deps, HOST_CHANGE), deps.identity.changes.host];
    for (const host of want.filter((one) => !have.includes(one))) {
      if (acting.platform) await carryOut(identityKind(deps, HOST_ASSIGN), acting, await payloadOf(acting.scope, { action: 'assign', host }));
      else await carryOut(change, acting, await payloadOf(acting.scope, { action: 'bind', host }));
    }
    for (const host of have.filter((one) => !want.includes(one))) await carryOut(change, acting, await payloadOf(acting.scope, { action: 'unbind', host }));
  },
});

const issuers: PartOf = (deps) => {
  const key = (item: JsonObject): string => text(item['issuer']);
  const kind = identityKind(deps, ISSUER_CHANGE);
  const payloadOf = (scope: TenantScope, { wanted, key: issuer }: { readonly wanted?: JsonObject; readonly key: string }): Promise<JsonObject> => deps.identity.changes.issuer(scope, wanted ? { config: wanted } : { remove: issuer });
  return {
    name: 'issuers', maker: 'identity.manage', checker: 'identity.manage', reader: 'identity.read',
    collect: async (scope) => listed(await deps.identity.issuers.list(scope), key),
    async permits(scope, who, wanted, current) {
      // The same question an issuer's own change asks: nobody maps a role they do not hold.
      for (const one of differences(wanted, current, key)) await kind.permits?.(scope, who, await payloadOf(scope, one));
    },
    async apply(acting, wanted, current) {
      const changed = differences(wanted, current, key);
      // One issuer per kind of subject: the one that goes makes room first.
      for (const one of [...changed.filter((item) => !item.wanted), ...changed.filter((item) => item.wanted)]) await carryOut(kind, acting, await payloadOf(acting.scope, one));
    },
  };
};

/** Bindings and connectors: proposed and then activated under the approval of the whole, or taken away. */
function registryPart<T>(name: string, of: (deps: ControlPlaneDeps) => Registry<T>, showsRevoked: boolean): PartOf {
  return (deps) => {
    const registry = of(deps);
    const key = (item: JsonObject): string => text(item['id']);
    return {
      name, maker: 'config.propose', checker: 'config.approve', reader: 'config.read',
      async collect(scope) {
        const all = await allOf((cursor) => registry.list(scope, { limit: 100, ...(cursor === undefined ? {} : { cursor }) }));
        return listed(all.filter(({ state }) => showsRevoked || state === 'approved').map(({ id, value, state }) => ({ id, value: value as object, state })), key);
      },
      async apply(acting, wanted, current) {
        const { scope, by } = acting;
        for (const { key: id, wanted: next } of differences(wanted, current, key)) {
          const now = await registry.active(scope, id);
          const replaces = now ? { digest: now.digest, state: now.state } : null;
          if (!next) {
            if (replaces) await carryOut(registry.changeKind, acting, { id, digest: null, replaces });
            continue;
          }
          if (!now || !same(asJson(now.value), next['value']) || now.state !== 'approved') await carryOut(registry.changeKind, acting, (await registry.propose(scope, next['value'] as unknown as T, by)).payload);
          if (next['state'] === 'revoked') await registry.revoke(scope, id, by);
        }
      },
    };
  };
}

const overlays: PartOf = ({ overlays: store, registry }) => {
  const key = (item: JsonObject): string => text(item['pack']);
  return {
    name: 'overlays', maker: 'config.propose', checker: 'config.approve', reader: 'config.read',
    async collect(scope) {
      const active = await Promise.all((await registry.packs(scope)).map(({ id }) => store.active(scope, id)));
      return listed(active.flatMap((one) => (one ? [one.overlay] : [])), key);
    },
    async apply(acting, wanted, current) {
      for (const { key: pack, wanted: next } of differences(wanted, current, key)) {
        if (next) await carryOut(store.changeKind, acting, (await store.propose(acting.scope, next, acting.by)).payload);
        else await carryOut(store.changeKind, acting, { pack, digest: null, replaces: (await store.active(acting.scope, pack))?.digest ?? null });
      }
    },
  };
};

const policies: PartOf = ({ policy: { ruleSets }, crypto }) => ({
  name: 'policies', maker: 'policy.propose', checker: 'policy.approve', reader: 'policy.read',
  async collect(scope) {
    const active = await ruleSets.active(scope);
    return active ? asJson((await ruleSets.loadActive(scope)).content) : null;
  },
  /** The same question as for a change of the rules alone: has anybody seen what they would have done? */
  async permits(scope, who, wanted, _current, as) {
    if (as !== 'checker' || wanted === null) return;
    const { content, digest } = loadRuleSet(wanted, crypto);
    await ruleSets.ready(scope, who, { version: content.version, digest });
  },
  async apply(acting, wanted) {
    if (wanted === null) return acting.keeps('policies: the rule set in force stays, because a tenant without one could do nothing');
    const { version, digest } = await ruleSets.store(acting.scope, wanted, acting.by);
    const active = await ruleSets.active(acting.scope);
    await carryOut(ruleSets.changeKind, acting, { version, digest, replaces: active ? { version: active.version, digest: active.digest } : null });
  },
});

const consent: PartOf = ({ trust: { consent: register } }) => {
  const key = (item: JsonObject): string => text(item['purpose']);
  return {
    name: 'consent', maker: 'privacy.manage', checker: 'config.approve', reader: 'config.read', key,
    async collect(scope) {
      const all = await allOf((cursor) => register.versions(scope, { limit: 100, ...(cursor === undefined ? {} : { cursor }) }));
      const active = await Promise.all([...new Set(all.map(({ purpose }) => purpose))].map((purpose) => register.activeVersion(scope, purpose)));
      return listed(active.flatMap((one) => (one ? [{ purpose: one.purpose, version: one.version, texts: one.texts }] : [])), key);
    },
    async apply({ scope, actor, keeps }, wanted, current) {
      for (const { key: purpose, wanted: next } of differences(wanted, current, key)) {
        if (!next) {
          keeps(`consent for ${purpose}: the text in force stays, because people agreed to it`, purpose);
          continue;
        }
        const [version, texts] = [text(next['version']), next['texts'] as LocalizedText];
        const known = await register.getVersion(scope, purpose, version);
        if (known && !same(known.texts, texts)) throw conflict(`the consent version ${version} is already stored with another text`);
        if (known?.status === 'retired') {
          keeps(`consent for ${purpose}: the text in force stays, because one that was replaced never comes back`, purpose);
          continue;
        }
        if (!known) await register.draftVersion(scope, { purpose, version, texts, actor });
        await register.activateVersion(scope, { purpose, version, actor });
      }
    },
  };
};

const retention: PartOf = (deps) => ({
  name: 'retention', maker: 'privacy.manage', checker: 'config.approve', reader: 'config.read',
  collect: async (scope) => ({ ...(await deps.trust.retention.getSchedule(scope))?.rules }),
  async apply({ scope, actor }, wanted, current) {
    const { retention: schedule } = deps.trust;
    const now = await schedule.getSchedule(scope);
    if (!same({ ...now?.rules }, current)) throw conflict('the retention schedule was changed meanwhile');
    await checkRetention(deps, scope, wanted as JsonObject);
    await schedule.setSchedule(scope, wanted as Record<string, number>, actor, { ifVersion: now?.version ?? 0 });
    await schedule.schedulePurge(scope);
  },
});

/** What a tenant that wrote nothing has: all of what the operator gives. */
const UNTOUCHED: TenantModelSettings = { allowedRoutes: '*', budgets: 'unlimited' };

const models: PartOf = ({ models: { settings } }) => ({
  name: 'models', maker: 'models.manage', checker: 'config.approve', reader: 'config.read',
  collect: async (scope) => asJson((await settings.get(scope)).own ?? UNTOUCHED),
  async apply({ scope, by }, wanted) {
    await settings.put(scope, wanted as unknown as TenantModelSettings, { by, ifVersion: (await settings.get(scope)).version });
  },
});

const channel: PartOf = ({ web, identity }) => ({
  name: 'channel', maker: 'tenant.manage', checker: 'config.approve', reader: 'config.read',
  collect: async (scope) => asJson({ web: await web.get(scope), access: await identity.access.get(scope) }),
  async apply({ scope, by }, wanted, current) {
    const [next, now] = [wanted as JsonObject, current as JsonObject];
    if (!same(next['web'], now['web'])) await web.set(scope, next['web'] as never, by);
    if (!same(next['access'], now['access'])) await identity.access.set(scope, next['access'] as never, by);
  },
});

const agents: PartOf = ({ identity }) => {
  const key = (item: JsonObject): string => text(item['id']);
  return {
    // Alone it needs no second person. In a bundle that person must be one who may read it.
    name: 'agents', maker: 'actions.manage', checker: 'identity.manage', reader: 'identity.read',
    // An agent that is disabled can do as much as one that was never registered: nothing.
    collect: async (scope) => listed((await allOf((cursor) => identity.agents.list(scope, { limit: 100, ...(cursor === undefined ? {} : { cursor }) }))).filter(({ status }) => status === 'active').map(({ id, displayName, scopes }) => ({ id, displayName, scopes })), key),
    async apply({ scope, by }, wanted, current) {
      for (const { key: id, wanted: next, current: now } of differences(wanted, current, key)) {
        const { displayName, scopes } = (next ?? now) as JsonObject;
        await identity.agents.register(scope, { id, displayName: text(displayName), scopes: scopes as string[], status: next ? 'active' : 'disabled', by });
      }
    },
  };
};

const exchanges: PartOf = ({ identity }) => {
  const key = (item: JsonObject): string => text(item['audience']);
  return {
    name: 'exchanges', maker: 'identity.manage', checker: 'identity.manage', reader: 'identity.read',
    collect: async (scope) => listed((await identity.exchanges.list(scope)).map(({ audience, exchanger, settings }) => ({ audience, exchanger, settings })), key),
    async apply({ scope, by }, wanted, current) {
      for (const { key: audience, wanted: next } of differences(wanted, current, key)) {
        if (next) await identity.exchanges.configure(scope, { audience, exchanger: text(next['exchanger']), settings: next['settings'] as JsonObject, by });
        else await identity.exchanges.remove(scope, audience, by);
      }
    },
  };
};

const roles: PartOf = ({ identity }) => {
  const key = (item: JsonObject): string => ((subject) => `${text(subject['kind'])}:${text(subject['id'])}`)(item['subject'] as JsonObject);
  const mine = (who: Principal): string[] => [`${who.kind}:${who.id}`, ...(who.responsible ? [`${who.responsible.kind}:${who.responsible.id}`] : [])];
  return {
    name: 'roles', maker: 'roles.manage', checker: 'roles.manage', reader: 'roles.read',
    // Someone with no role who is not shut out holds what somebody nobody ever named holds.
    collect: async (scope) => listed((await allOf((cursor) => identity.roles.list(scope, { limit: 100, ...(cursor === undefined ? {} : { cursor }) }))).filter(({ roles: held, status }) => held.length > 0 || status === 'disabled').map(({ subject, roles: held, status }) => ({ subject, roles: [...held].sort(), status })), key),
    async permits(_scope, who, wanted, current) {
      if (differences(wanted, current, key).some(({ key: subject }) => mine(who).includes(subject))) throw new PlatformError(ErrorCodes.FORBIDDEN, 'control plane: this would change your own roles');
    },
    async apply({ scope, by }, wanted, current) {
      for (const { wanted: next, current: now } of differences(wanted, current, key)) {
        const { subject } = (next ?? now) as unknown as RoleAssignment;
        await identity.roles.assign(scope, { subject, roles: next ? (next['roles'] as string[]) : [], status: next?.['status'] === 'disabled' ? 'disabled' : 'active', by });
      }
    },
  };
};

const PARTS: readonly PartOf[] = [
  hosts, issuers,
  registryPart('connectors', ({ gateway }) => gateway.connectors, false), registryPart('bindings', ({ gateway }) => gateway.bindings, true),
  overlays, policies, consent, retention, models, channel, knowledgePart, agents, exchanges, roles,
];

export const partsOf = (deps: ControlPlaneDeps): readonly Part[] => PARTS.map((part) => part(deps));

/** Refuses content whose parts are not the ones a bundle has, before any of it is looked at. */
export function checkParts(parts: readonly Part[], content: Readonly<Record<string, JsonValue>>): void {
  const names = ['tenant', ...parts.map(({ name }) => name)].sort();
  if (Object.keys(content).sort().join() !== names.join()) throw invalid('the bundle does not have the parts of this format');
  for (const { name } of parts) {
    const value = content[name];
    const list = !['policies', 'retention', 'models', 'channel', 'knowledge'].includes(name);
    if (list ? !Array.isArray(value) || value.length > 5000 : name === 'policies' && value === null ? false : typeof value !== 'object' || value === null || Array.isArray(value)) throw invalid(`the part ${name} of the bundle is not usable`);
    if (list && name !== 'hosts' && listOf(value as JsonValue).some((item) => typeof item !== 'object' || item === null || Array.isArray(item))) throw invalid(`the part ${name} of the bundle is not usable`);
  }
  if ((content['hosts'] as unknown[]).some((host) => typeof host !== 'string')) throw invalid('the part hosts of the bundle is not usable');
}
export type { Acting };
