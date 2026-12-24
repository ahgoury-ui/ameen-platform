/**
 * Roles and permissions. The permissions are a fixed list; a role is a fixed set of them; what a
 * tenant decides is who holds which role. Nothing is granted that is not listed: an unknown
 * permission, an unknown role and a principal of another tenant all end in a refusal.
 */
import { tenantIdOf, type ActorRef, type JsonObject, type Principal, type TenantScope } from '@ameen/kernel';
import { checkedText, forbidden, invalid, iso, keyOf, recordedChange, recordRefusal, unauthenticated, type IdentityDeps } from './common.js';

export const PERMISSIONS = Object.freeze([
  'chat.use',
  'tenant.read', 'tenant.manage',
  'keys.read', 'keys.manage',
  'identity.read', 'identity.manage',
  'roles.read', 'roles.manage',
  'policy.read', 'policy.propose', 'policy.approve',
  'config.read', 'config.propose', 'config.approve',
  'conversations.read', 'conversations.handle',
  'knowledge.manage', 'actions.manage', 'models.manage',
  'privacy.manage', 'security.manage',
  'audit.read', 'usage.read',
  'break_glass.use',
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
  engineer: { level: 'tenant', permissions: ['config.read', 'config.propose', 'actions.manage', 'models.manage', 'knowledge.manage', 'policy.read', 'identity.read', 'keys.read', 'usage.read'] },
  business: { level: 'tenant', permissions: ['config.read', 'config.propose', 'knowledge.manage', 'conversations.read', 'usage.read'] },
  operations: { level: 'tenant', permissions: ['conversations.read', 'conversations.handle', 'config.read'] },
  risk: { level: 'tenant', permissions: ['policy.read', 'policy.propose', 'policy.approve', 'config.read', 'config.approve', 'conversations.read', 'audit.read'] },
  privacy: { level: 'tenant', permissions: ['privacy.manage', 'config.read', 'conversations.read', 'audit.read'] },
  security: { level: 'tenant', permissions: ['security.manage', 'keys.read', 'keys.manage', 'identity.read', 'identity.manage', 'roles.read', 'roles.manage', 'config.read', 'config.approve', 'audit.read', 'break_glass.use'] },
  auditor: { level: 'tenant', permissions: READ },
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
export function checkRoleNames(names: readonly string[], level: 'tenant' | 'platform'): string[] {
  if (!Array.isArray(names) || names.length > 16) throw invalid('roles must list up to 16 role names');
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

export interface Roles {
  /** Sets the roles of a subject in the scope's tenant. Nobody sets their own. */
  assign(scope: TenantScope, input: { readonly subject: RoleAssignment['subject']; readonly roles: readonly string[]; readonly status?: RoleAssignment['status']; readonly actor: ActorRef }): Promise<RoleAssignment>;
  assignment(scope: TenantScope, subject: RoleAssignment['subject']): Promise<RoleAssignment | undefined>;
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
  if (principal?.expiresAt !== undefined && deps.clock.now() >= Date.parse(principal.expiresAt)) throw unauthenticated('principal_expired', 'the sign-in has expired');
  const reason = denial(tenantId, principal, permission);
  if (reason === undefined) return;
  const actor: ActorRef = { kind: principal?.kind ?? 'system', id: checkedText(String(principal?.id ?? 'unknown').slice(0, 256) || 'unknown', 'id') };
  await recordRefusal(deps, scope, 'identity.access.denied', `permission:${String(permission).slice(0, 128)}`, { reason }, actor);
  throw forbidden(reason);
}

async function assign(deps: IdentityDeps, scope: TenantScope, input: Parameters<Roles['assign']>[1]): Promise<RoleAssignment> {
  const subject = { kind: input.subject.kind, id: checkedText(input.subject.id, 'subject id') };
  if (!['staff', 'service'].includes(subject.kind)) throw invalid('roles are assigned to staff and services');
  if (input.actor.id === subject.id || input.actor.onBehalfOf?.id === subject.id) throw forbidden('own_roles', 'nobody sets their own roles');
  const assignment: RoleAssignment = { subject, roles: checkRoleNames(input.roles, 'tenant'), status: input.status ?? 'active', updatedAt: iso(deps.clock.now()), updatedBy: input.actor };
  if (assignment.status !== 'active' && assignment.status !== 'disabled') throw invalid('status must be active or disabled');
  const facts = { subject, roles: [...assignment.roles], status: assignment.status };
  await recordedChange(deps, scope, 'identity.roles.assigned', input.actor, `subject:${subject.kind}:${assignmentKey(deps, subject)}`, facts, () => deps.storage.kv.set(scope, ASSIGNMENTS, assignmentKey(deps, subject), assignment as unknown as JsonObject));
  return assignment;
}

export function createRoles(deps: IdentityDeps): Roles {
  return {
    assign: (scope, input) => assign(deps, scope, input),
    assignment: async (scope, subject) => (await deps.storage.kv.get<JsonObject>(scope, ASSIGNMENTS, assignmentKey(deps, subject)))?.value as unknown as RoleAssignment | undefined,
    authorize: (scope, principal, permission) => authorize(deps, scope, principal, permission),
  };
}
