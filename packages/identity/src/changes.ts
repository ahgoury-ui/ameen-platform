/**
 * Issuers and host names as changes that need a second person, so that a tenant's own staff can
 * make them (0058). Whoever sets an issuer's keys or its role map decides who everybody is, so
 * neither the one who asks nor the one who approves may give a role they do not hold themselves.
 * A name a tenant asks for must be shown to be its own by a record in the DNS; a name without one
 * is bound by two of the operator's people.
 */
import { tenantIdOf, type ActorRef, type JsonObject, type Principal, type TenantScope } from '@ameen/kernel';
import { checkedText, conflict, invalid, keyOf, type IdentityDeps } from './common.js';
import type { HostInternals } from './hosts.js';
import type { IssuerInternals } from './issuers.js';
import { guardGrant } from './roles.js';

/** The same shape as the policy module's `ChangeKind`, which this layer may not import. Registered by the composition root. */
export interface IdentityChangeKind {
  readonly kind: string;
  readonly proposePermission: string;
  readonly approvePermission: string;
  readonly breakGlass: false;
  subjectOf(payload: JsonObject): string;
  permits?(scope: TenantScope, who: Principal, payload: JsonObject): Promise<void>;
  apply(scope: TenantScope, change: { readonly payload: JsonObject; readonly appliedBy: ActorRef }): Promise<void>;
}

export const ISSUER_CHANGE = 'identity.issuer.change';
export const HOST_CHANGE = 'identity.host.change';
export const HOST_ASSIGN = 'identity.host.assign';

/** Whether the DNS record of a name holds this text. */
export type HostProof = (record: string, expected: string) => Promise<boolean>;

export interface HostChallenge {
  /** The TXT record to make. */
  readonly record: string;
  readonly value: string;
}

export interface IdentityChanges {
  readonly kinds: readonly IdentityChangeKind[];
  /** The content of a change of an issuer: what it becomes, and what it replaces. `config` absent: the issuer is removed. */
  issuer(scope: TenantScope, input: { readonly config: unknown } | { readonly remove: string }): Promise<JsonObject>;
  /** The content of a change of a host name, over the binding the name has now. `assign` is the operator's, without a proof in the DNS. */
  host(scope: TenantScope, input: { readonly action: 'bind' | 'unbind' | 'assign'; readonly host: string }): Promise<JsonObject>;
  /** What the owner of a name writes into the DNS to show that this tenant may have it. */
  hostChallenge(scope: TenantScope, host: string): HostChallenge;
}

const isSet = (payload: JsonObject): boolean => payload['action'] === 'set';

function replacesOf(payload: JsonObject): string | null {
  const { replaces } = payload as { replaces?: unknown };
  if (replaces !== null && (typeof replaces !== 'string' || !/^sha-256:[A-Za-z0-9_-]{43}$/.test(replaces))) throw invalid('the change names what it replaces');
  return replaces;
}

/** Exactly these members and no other: nothing goes before the second person that is not looked at when it is applied. */
function only(payload: JsonObject, names: readonly string[]): void {
  if (Object.keys(payload).length !== names.length || !names.every((name) => Object.hasOwn(payload, name))) throw invalid(`the content holds exactly ${names.join(', ')}`);
}

function issuerKind(deps: IdentityDeps, issuers: IssuerInternals): IdentityChangeKind {
  const issuerOf = (payload: JsonObject): string => {
    replacesOf(payload);
    if (payload['action'] !== 'set' && payload['action'] !== 'remove') throw invalid('the action is set or remove');
    only(payload, isSet(payload) ? ['action', 'config', 'replaces'] : ['action', 'issuer', 'replaces']);
    return isSet(payload) ? issuers.check(payload['config']).issuer : checkedText(payload['issuer'], 'issuer', 512);
  };
  return {
    kind: ISSUER_CHANGE, proposePermission: 'identity.manage', approvePermission: 'identity.manage', breakGlass: false,
    subjectOf: (payload) => `issuer:${keyOf(deps.crypto, issuerOf(payload))}`,
    async permits(scope, who, payload) {
      issuerOf(payload);
      if (isSet(payload)) await guardGrant(deps, scope, who, Object.values(issuers.check(payload['config']).roleMap ?? {}), [], 'issuer');
    },
    async apply(scope, { payload, appliedBy }) {
      const issuer = issuerOf(payload);
      if (isSet(payload)) await issuers.write(scope, payload['config'], appliedBy, replacesOf(payload));
      else await issuers.erase(scope, issuer, appliedBy, replacesOf(payload));
    },
  };
}

type Challenge = (scope: TenantScope, host: string) => HostChallenge;

function hostKinds(hosts: HostInternals, proof: HostProof, challenge: Challenge): readonly IdentityChangeKind[] {
  const hostChange: IdentityChangeKind = {
    kind: HOST_CHANGE, proposePermission: 'tenant.manage', approvePermission: 'identity.manage', breakGlass: false,
    subjectOf(payload) {
      only(payload, ['action', 'host', 'replaces']);
      replacesOf(payload);
      if (payload['action'] !== 'bind' && payload['action'] !== 'unbind') throw invalid('the action is bind or unbind');
      return `host:${hosts.check(payload['host'])}`;
    },
    async apply(scope, { payload, appliedBy }) {
      const name = hosts.check(payload['host']);
      if (payload['action'] === 'unbind') return void (await hosts.release(scope, name, appliedBy, replacesOf(payload)));
      const { record, value } = challenge(scope, name);
      if (!(await proof(record, value))) throw conflict(`the DNS record ${record} does not show that this name may be bound to this tenant`);
      await hosts.assign(scope, name, appliedBy, replacesOf(payload));
    },
  };
  const hostAssign: IdentityChangeKind = {
    kind: HOST_ASSIGN, proposePermission: 'platform.tenants.manage', approvePermission: 'platform.tenants.manage', breakGlass: false,
    subjectOf(payload) {
      only(payload, ['host', 'replaces']);
      replacesOf(payload);
      return `host:${hosts.check(payload['host'])}`;
    },
    apply: async (scope, { payload, appliedBy }) => void (await hosts.assign(scope, hosts.check(payload['host']), appliedBy, replacesOf(payload))),
  };
  return [hostChange, hostAssign];
}

export function createIdentityChanges(deps: IdentityDeps, issuers: IssuerInternals, hosts: HostInternals, proof: HostProof = async () => false): IdentityChanges {
  const challenge: Challenge = (scope, host) => {
    const name = hosts.check(host);
    return { record: `_ameen-host.${name}`, value: `ameen-host=${keyOf(deps.crypto, 'ameen.host-proof.v1', tenantIdOf(scope), name)}` };
  };
  return Object.freeze({
    kinds: Object.freeze([issuerKind(deps, issuers), ...hostKinds(hosts, proof, challenge)]),
    async issuer(scope, input) {
      if ('remove' in input) return { action: 'remove', issuer: checkedText(input.remove, 'issuer', 512), replaces: await issuers.digest(scope, input.remove) };
      const config = issuers.check(input.config);
      return { action: 'set', config: JSON.parse(JSON.stringify(config)) as JsonObject, replaces: await issuers.digest(scope, config.issuer) };
    },
    async host(scope, { action, host }) {
      const name = hosts.check(host);
      const replaces = await hosts.binding(scope, name);
      if (action !== 'assign' && action !== 'bind' && action !== 'unbind') throw invalid('the action is bind or unbind');
      if (action === 'unbind' && replaces === null) throw conflict('this name is not bound to this tenant');
      return action === 'assign' ? { host: name, replaces } : { action, host: name, replaces };
    },
    hostChallenge: challenge,
  } satisfies IdentityChanges);
}
