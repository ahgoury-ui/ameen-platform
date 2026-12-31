/**
 * Roles and permissions. The permissions are a fixed list; a role is a fixed set of them; what a
 * tenant decides is who holds which role. Nothing is granted that is not listed: an unknown
 * permission, an unknown role and a principal of another tenant all end in a refusal.
 */
import { ErrorCodes, PlatformError, tenantIdOf, type ActorRef, type JsonObject, type PageOptions, type Principal, type TenantScope, type WriteCondition } from '@ameen/kernel';
import { checkedText, forbidden, invalid, iso, keyOf, recordedChange, recordRefusal, unauthenticated, withVersion, type IdentityDeps, type Stored } from './common.js';

export const PERMISSIONS = Object.freeze([
  'chat.use',
  'tenant.read', 'tenant.manage',
  'keys.read', 'keys.manage',
  'identity.read', 'identity.manage',
  'roles.read', 'roles.manage',
  'scopes.grant',
  'policy.read', 'policy.propose', 'policy.approve',
  'config.read', 'config.propose', 'config.approve',
  'conversations.read', 'conversations.handle',
  'knowledge.manage', 'actions.manage', 'models.manage',
  'privacy.manage', 'security.manage',
  'audit.read', 'usage.read',
  // A signed pack of evidence that leaves the platform.
  'evidence.create',
  'break_glass.use', 'break_glass.review',
  // The second person of an action that needs two, and the outcome of a write that was interrupted (0057).
  'actions.confirm', 'actions.settle',
  // The kill switch of a tenant, and the one of the deployment.
  'switches.set', 'platform.switches.set',
  'platform.tenants.read', 'platform.tenants.manage', 'platform.audit.read',
] as const);
export type Permission = (typeof PERMISSIONS)[number];

const READ: readonly Permission[] = ['tenant.read', 'keys.read', 'identity.read', 'roles.read', 'policy.read', 'config.read', 'conversations.read', 'audit.read', 'usage.read'];
const TENANT_ALL = PERMISSIONS.filter((permission) => !permission.startsWith('platform.'));

export interface RoleDef {
  /** `tenant`: assigned inside a tenant, by that tenant. `platform`: only through an issuer of the platform itself. */
  readonly level: 'tenant' | 'platform';
  readonly permissions: readonly Permission[];
}

/** Platform roles carry the `platform:` prefix, so that no tenant can name one by accident or on purpose. */
export const ROLES: Readonly<Record<string, RoleDef>> = Object.freeze({
  tenant_admin: { level: 'tenant', permissions: TENANT_ALL },
  engineer: { level: 'tenant', permissions: ['config.read', 'config.propose', 'scopes.grant', 'actions.manage', 'models.manage', 'knowledge.manage', 'policy.read', 'identity.read', 'keys.read', 'usage.read'] },
  business: { level: 'tenant', permissions: ['config.read', 'config.propose', 'knowledge.manage', 'conversations.read', 'usage.read'] },
  operations: { level: 'tenant', permissions: ['conversations.read', 'conversations.handle', 'actions.confirm', 'actions.settle', 'switches.set', 'config.read'] },
  /** Answers customers whose requests wait for a person. Approves no action, stops nothing, and sees nothing of how the assistant is set up, nor how it handled the messages of everybody. */
  desk: { level: 'tenant', permissions: ['conversations.handle'] },
  risk: { level: 'tenant', permissions: ['policy.read', 'policy.propose', 'policy.approve', 'config.read', 'config.approve', 'conversations.read', 'audit.read', 'evidence.create', 'break_glass.review', 'actions.confirm'] },
  privacy: { level: 'tenant', permissions: ['privacy.manage', 'config.read', 'conversations.read', 'audit.read'] },
  security: { level: 'tenant', permissions: ['chat.use', 'security.manage', 'keys.read', 'keys.manage', 'identity.read', 'identity.manage', 'roles.read', 'roles.manage', 'config.read', 'config.approve', 'audit.read', 'break_glass.use', 'switches.set'] },
  auditor: { level: 'tenant', permissions: [...READ, 'evidence.create'] },
  service: { level: 'tenant', permissions: ['chat.use'] },
  customer: { level: 'tenant', permissions: ['chat.use'] },
  'platform:owner': { level: 'platform', permissions: PERMISSIONS },
  'platform:operator': { level: 'platform', permissions: ['platform.tenants.read', 'tenant.read', 'config.read', 'usage.read'] },
  'platform:auditor': { level: 'platform', permissions: ['platform.tenants.read', 'platform.audit.read', ...READ] },
});

export function isPermission(value: unknown): value is Permission {
  return typeof value === 'string' && (PERMISSIONS as readonly string[]).includes(value);
}

/** The roles of a list that exist at the given level, each once. `validation_failed` for any other. */
export function checkRoleNames(names: readonly string[], level: 'tenant' | 'platform', max = 16): string[] {
  if (!Array.isArray(names) || names.length > max) throw invalid(`roles must list up to ${max} role names`);
  for (const name of names) {
    if (typeof name !== 'string' || !Object.hasOwn(ROLES, name)) throw invalid('unknown role');
    if (ROLES[name]?.level === 'platform' && level !== 'platform') throw invalid('a platform role cannot be given inside a tenant');
  }
  return [...new Set(names)];
}

/** The roles of a list that exist and may be held at this level; the rest are dropped without a word. For names that come from a token. */
export function knownRoles(names: readonly string[], level: 'tenant' | 'platform'): string[] {
  return [...new Set(names.filter((name) => Object.hasOwn(ROLES, name) && (level === 'platform' || ROLES[name]?.level === 'tenant')))];
}

export function permissionsOf(roles: readonly string[]): Set<Permission> {
  const held = new Set<Permission>();
  for (const role of roles) for (const permission of (Object.hasOwn(ROLES, role) ? ROLES[role]?.permissions : undefined) ?? []) held.add(permission);
  return held;
}

/** `namespace:name`, where the name may end in `.*`, or be `*` alone. Such as `action:orders.cancel`, `action:orders.*`, `action:*`. */
const SCOPE_PATTERN = /^[a-z][a-z0-9_]{0,31}:(\*|[A-Za-z0-9][A-Za-z0-9_-]{0,63}(\.[A-Za-z0-9][A-Za-z0-9_-]{0,63}){0,7}(\.\*)?)$/;

export const isScope = (value: unknown): value is string => typeof value === 'string' && value.length <= 256 && SCOPE_PATTERN.test(value);

export function checkScopes(scopes: readonly string[]): string[] {
  if (!Array.isArray(scopes) || scopes.length > 64 || !scopes.every(isScope)) throw invalid('scopes must list up to 64 scopes such as action:orders.cancel or action:orders.*');
  return [...new Set(scopes)];
}

/** Whether one of the granted scopes covers the required one. A required scope is always a full name, never a pattern. */
export function scopeAllows(granted: readonly string[], required: string): boolean {
  if (!isScope(required) || required.endsWith('*')) return false;
  const namespace = required.slice(0, required.indexOf(':') + 1);
  return granted.some((scope) => {
    if (!isScope(scope)) return false;
    if (scope === required || scope === `${namespace}*`) return true;
    return scope.endsWith('.*') && required.startsWith(scope.slice(0, -1));
  });
}

/** Whether the granted scopes cover a scope that may itself be a pattern: `action:orders.*` is covered by itself and by `action:*`, never by `action:orders.cancel`. */
function scopeCovered(granted: readonly string[], wanted: string): boolean {
  if (!wanted.endsWith('*')) return scopeAllows(granted, wanted);
  const namespace = wanted.slice(0, wanted.indexOf(':') + 1);
  return granted.some((scope) => isScope(scope) && (scope === wanted || scope === `${namespace}*` || (scope.endsWith('.*') && wanted.startsWith(scope.slice(0, -1)))));
}

/** The person a principal counts as: the one behind its credential, or itself when it is a person. */
export function personOf(principal: Principal): { readonly kind: ActorRef['kind']; readonly id: string } | undefined {
  if (principal.responsible) return { kind: principal.responsible.kind, id: principal.responsible.id };
  return principal.kind === 'staff' ? { kind: 'staff', id: principal.id } : undefined;
}

/** How a principal is named in the record: itself, with the person behind it. */
export function actorOf(principal: Principal): ActorRef {
  return principal.responsible ? { kind: principal.kind, id: principal.id, onBehalfOf: { kind: principal.responsible.kind, id: principal.responsible.id } } : { kind: principal.kind, id: principal.id };
}

/** What a principal holds through its roles. An agent holds nothing that way, and a customer only what a customer holds. */
export function heldBy(principal: Principal): Set<Permission> {
  if (principal.kind === 'agent' || principal.kind === 'external_agent') return new Set();
  return permissionsOf(principal.kind === 'customer' ? ['customer'] : principal.roles);
}

/**
 * Nobody hands out more than they hold. The roles given must not carry a permission the giver
 * lacks at this moment; a scope given must be one the giver holds, unless the giver may grant
 * scopes (`scopes.grant`). So a credential made by someone is never worth more than that someone.
 */
export function checkGrant(giver: Principal, roles: readonly string[], scopes: readonly string[]): void {
  const held = heldBy(giver);
  for (const permission of permissionsOf(roles)) if (!held.has(permission)) throw forbidden('grant_exceeds_own', `this would give ${permission}, which you do not hold yourself`);
  if (held.has('scopes.grant')) return;
  for (const scope of scopes) if (!scopeCovered(giver.scopes, scope)) throw forbidden('grant_exceeds_own', 'this would give a scope you do not hold yourself');
}

/** `checkGrant`, with the refusal recorded. */
export async function guardGrant(deps: IdentityDeps, scope: TenantScope, giver: Principal, roles: readonly string[], scopes: readonly string[], what: string): Promise<void> {
  try {
    checkGrant(giver, roles, scopes);
  } catch (error) {
    await recordRefusal(deps, scope, 'identity.access.denied', what, { reason: 'grant_exceeds_own', roles: [...roles], scopes: [...scopes] }, actorOf(giver));
    throw error;
  }
}

export const ASSIGNMENTS = 'identity.assignments';

/** The roles one person or service holds in one tenant, beside any that their sign-in brings. */
export interface RoleAssignment {
  readonly subject: { readonly kind: ActorRef['kind']; readonly id: string };
  readonly roles: readonly string[];
  /** `disabled`: the subject can no longer sign in to this tenant at all. */
  readonly status: 'active' | 'disabled';
  readonly updatedAt: string;
  readonly updatedBy: ActorRef;
}

export interface RoleAssignmentPage {
  readonly items: readonly Stored<RoleAssignment>[];
  readonly cursor?: string;
}

export interface Roles {
  /** Sets the roles of a subject in the scope's tenant. Needs `roles.manage`. Nobody sets their own, through any credential of theirs. */
  assign(scope: TenantScope, input: { readonly subject: RoleAssignment['subject']; readonly roles: readonly string[]; readonly status?: RoleAssignment['status']; readonly by: Principal }, over?: WriteCondition): Promise<RoleAssignment>;
  assignment(scope: TenantScope, subject: RoleAssignment['subject']): Promise<Stored<RoleAssignment> | undefined>;
  /** In no order that means anything. */
  list(scope: TenantScope, options?: PageOptions): Promise<RoleAssignmentPage>;
  /** Resolves when the principal holds the permission in the scope's tenant; `forbidden` otherwise, recorded. */
  authorize(scope: TenantScope, principal: Principal, permission: string): Promise<void>;
}

const assignmentKey = (deps: IdentityDeps, subject: RoleAssignment['subject']): string => keyOf(deps.crypto, subject.kind, subject.id);

/** Why the principal may not, or `undefined` when it may. */
function denial(tenantId: string, principal: Principal, permission: string): string | undefined {
  if (typeof principal !== 'object' || principal === null || !Array.isArray(principal.roles) || !Array.isArray(principal.scopes)) return 'principal_invalid';
  if (principal.tenantId !== tenantId) return 'other_tenant';
  if (typeof permission !== 'string') return 'permission_unknown';
  if (permission.includes(':')) return scopeAllows(principal.scopes, permission) ? undefined : 'scope_missing';
  if (!isPermission(permission)) return 'permission_unknown';
  // An agent acts through its scopes alone: it never holds an administrative permission.
  if (principal.kind === 'agent' || principal.kind === 'external_agent') return 'agents_hold_scopes_only';
  const roles = principal.kind === 'customer' ? ['customer'] : principal.roles;
  return permissionsOf(roles).has(permission) ? undefined : 'permission_missing';
}

async function authorize(deps: IdentityDeps, scope: TenantScope, principal: Principal, permission: string): Promise<void> {
  const tenantId = tenantIdOf(scope);
  const expired = principal?.expiresAt !== undefined && deps.clock.now() >= Date.parse(principal.expiresAt);
  const reason = expired ? 'principal_expired' : denial(tenantId, principal, permission);
  if (reason === undefined) return;
  const actor: ActorRef = { kind: principal?.kind ?? 'system', id: checkedText(String(principal?.id ?? 'unknown').slice(0, 256) || 'unknown', 'id') };
  await recordRefusal(deps, scope, 'identity.access.denied', `permission:${String(permission).slice(0, 128)}`, { reason }, actor);
  if (expired) throw unauthenticated('principal_expired', 'the sign-in has expired');
  throw forbidden(reason);
}

/** The roles a subject's sign-in could bring through the role maps of the issuers that can sign it in. Given by the module that knows the issuers. */
export type MappableRoles = (scope: TenantScope, subject: RoleAssignment['subject']) => Promise<readonly string[]>;

async function assign(deps: IdentityDeps, mappable: MappableRoles, scope: TenantScope, input: Parameters<Roles['assign']>[1], over: WriteCondition): Promise<RoleAssignment> {
  const subject = { kind: input.subject.kind, id: checkedText(input.subject.id, 'subject id') };
  if (!['staff', 'service'].includes(subject.kind)) throw invalid('roles are assigned to staff and services');
  await authorize(deps, scope, input.by, 'roles.manage');
  const actor = actorOf(input.by);
  const refuse = async (reason: string, detail: string): Promise<never> => {
    await recordRefusal(deps, scope, 'identity.access.denied', 'permission:roles.manage', { reason }, actor);
    throw forbidden(reason, detail);
  };
  // Roles are given by a person, or with a credential a person answers for. A credential nobody
  // answers for could otherwise be given roles by someone and hand them back to that someone.
  const person = personOf(input.by);
  if (person === undefined || person.kind !== 'staff') await refuse('no_person', 'roles are assigned by a member of staff, or with a credential a member of staff answers for');
  // Whoever acts, through whatever credential: the person behind it is the one acting.
  if (input.by.id === subject.id || person?.id === subject.id) await refuse('own_roles', 'nobody sets their own roles');
  const roles = checkRoleNames(input.roles, 'tenant');
  // To any subject, of any kind: nobody gives a role that carries a permission they lack themselves.
  const what = `subject:${subject.kind}:${assignmentKey(deps, subject)}`;
  await guardGrant(deps, scope, input.by, roles, [], what);
  const assignment: RoleAssignment = { subject, roles, status: input.status ?? 'active', updatedAt: iso(deps.clock.now()), updatedBy: actor };
  if (assignment.status !== 'active' && assignment.status !== 'disabled') throw invalid('status must be active or disabled');
  const current = await deps.storage.kv.get<JsonObject>(scope, ASSIGNMENTS, assignmentKey(deps, subject));
  if (over.ifVersion !== undefined && over.ifVersion !== (current?.version ?? 0)) throw new PlatformError(ErrorCodes.CONFLICT, 'this was changed since it was looked at');
  // Letting someone back in gives them everything their sign-in brings. What a token will carry is
  // not known here; what the issuer's role map could give is. So whoever re-enables a subject must
  // hold all of that, and what the subject was last assigned.
  if ((current?.value as unknown as RoleAssignment | undefined)?.status === 'disabled' && assignment.status === 'active') {
    const before = (current?.value as unknown as RoleAssignment).roles;
    await guardGrant(deps, scope, input.by, knownRoles([...(Array.isArray(before) ? before : []), ...(await mappable(scope, subject))], 'platform'), [], what);
  }
  const facts = { subject, roles: [...assignment.roles], status: assignment.status };
  // Written over the assignment that was looked at, so that two changes at once do not both hold.
  await recordedChange(deps, scope, 'identity.roles.assigned', actor, what, facts, () => deps.storage.kv.set(scope, ASSIGNMENTS, assignmentKey(deps, subject), assignment as unknown as JsonObject, { ifVersion: current?.version ?? 0 }));
  return assignment;
}

export function createRoles(deps: IdentityDeps, mappable: MappableRoles = async () => []): Roles {
  return {
    assign: (scope, input, over = {}) => assign(deps, mappable, scope, input, over),
    async assignment(scope, subject) {
      const found = await deps.storage.kv.get<JsonObject>(scope, ASSIGNMENTS, assignmentKey(deps, subject));
      return found && withVersion<RoleAssignment>(found);
    },
    async list(scope, options = {}) {
      const { items, cursor } = await deps.storage.kv.list(scope, ASSIGNMENTS, options);
      return { items: items.map((entry) => withVersion<RoleAssignment>(entry)), ...(cursor === undefined ? {} : { cursor }) };
    },
    authorize: (scope, principal, permission) => authorize(deps, scope, principal, permission),
  };
}
