import type { Principal, TenantId } from '@ameen/kernel';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { PERMISSIONS, ROLES, permissionsOf, scopeAllows } from '../src/index.js';
import { ADMIN, staffOf, BANK, HOTEL, START, fixture, rejectsWith } from './fakes.js';

function who(overrides: Partial<Principal> = {}): Principal {
  return { kind: 'staff', id: 'staff-alice', tenantId: BANK as TenantId, authLevel: 'authenticated', roles: [], scopes: [], authenticatedAt: new Date(START).toISOString(), ...overrides };
}

describe('roles and permissions', () => {
  it('every role holds only permissions that exist, and tenant roles hold nothing of the platform', () => {
    for (const [name, role] of Object.entries(ROLES)) {
      for (const permission of role.permissions) assert.ok(PERMISSIONS.includes(permission), `${name}: ${permission}`);
      assert.equal(name.startsWith('platform:'), role.level === 'platform', name);
      if (role.level === 'tenant') assert.ok(!role.permissions.some((permission) => permission.startsWith('platform.')), name);
    }
    assert.ok(Object.isFrozen(ROLES) && Object.isFrozen(PERMISSIONS));
  });

  it('only administrators and risk hold both halves of a two-person change, and they still need a second person', () => {
    for (const [name, role] of Object.entries(ROLES)) {
      if (name === 'tenant_admin' || name === 'platform:owner' || name === 'risk') continue;
      assert.ok(!(role.permissions.includes('config.propose') && role.permissions.includes('config.approve')), name);
      assert.ok(!(role.permissions.includes('policy.propose') && role.permissions.includes('policy.approve')), name);
    }
  });

  it('authorises what the roles hold and denies everything else', async () => {
    const f = fixture();
    const table: [string, Principal, string, string | undefined][] = [
      ['an engineer proposes configuration', who({ roles: ['engineer'] }), 'config.propose', undefined],
      ['an engineer does not approve it', who({ roles: ['engineer'] }), 'config.approve', 'permission_missing'],
      ['risk approves policy', who({ roles: ['risk'] }), 'policy.approve', undefined],
      ['an auditor reads', who({ roles: ['auditor'] }), 'audit.read', undefined],
      ['an auditor changes nothing', who({ roles: ['auditor'] }), 'keys.manage', 'permission_missing'],
      ['two roles add up', who({ roles: ['auditor', 'operations'] }), 'conversations.handle', undefined],
      ['no roles, no permission', who(), 'tenant.read', 'permission_missing'],
      ['an unknown role gives nothing', who({ roles: ['root', '__proto__', 'constructor'] }), 'tenant.read', 'permission_missing'],
      ['an unknown permission is denied even to an administrator', who({ roles: ['tenant_admin'] }), 'everything', 'permission_unknown'],
      ['so is an inherited name', who({ roles: ['tenant_admin'] }), 'toString', 'permission_unknown'],
      ['a tenant administrator holds nothing of the platform', who({ roles: ['tenant_admin'] }), 'platform.tenants.manage', 'permission_missing'],
      ['the platform owner does', who({ id: 'platform:op', roles: ['platform:owner'] }), 'platform.tenants.manage', undefined],
      ['a principal of another tenant', who({ tenantId: HOTEL as TenantId, roles: ['tenant_admin'] }), 'tenant.read', 'other_tenant'],
      ['a customer may chat', who({ kind: 'customer', id: 'cust-7' }), 'chat.use', undefined],
      ['a customer holds no role it claims', who({ kind: 'customer', id: 'cust-7', roles: ['tenant_admin'] }), 'tenant.read', 'permission_missing'],
      ['an agent holds no permission, whatever roles it carries', who({ kind: 'agent', id: 'orders', roles: ['tenant_admin'] }), 'tenant.read', 'agents_hold_scopes_only'],
      ['an agent may use an action in its scopes', who({ kind: 'agent', id: 'orders', scopes: ['action:orders.*'] }), 'action:orders.cancel', undefined],
      ['and no other', who({ kind: 'agent', id: 'orders', scopes: ['action:orders.*'] }), 'action:payments.send', 'scope_missing'],
      ['roles are not scopes', who({ roles: ['tenant_admin'] }), 'action:orders.cancel', 'scope_missing'],
      ['something that is no principal', { roles: 'tenant_admin' } as unknown as Principal, 'tenant.read', 'principal_invalid'],
    ];
    for (const [name, principal, permission, reason] of table) {
      if (reason === undefined) await f.authorize(f.bank, principal, permission);
      else await rejectsWith(f.authorize(f.bank, principal, permission), 'forbidden', reason, name);
    }
    const denied = table.filter(([, , , reason]) => reason !== undefined).length;
    assert.equal(f.ledger.types().filter((type) => type === 'identity.access.denied').length, denied, 'every denial is recorded');
    assert.deepEqual(f.ledger.last('identity.access.denied').data, { reason: 'principal_invalid' });
  });

  it('an expired sign-in authorises nothing', async () => {
    const f = fixture();
    const principal = who({ roles: ['tenant_admin'], expiresAt: new Date(START + 1000).toISOString() });
    await f.authorize(f.bank, principal, 'tenant.read');
    f.clock.advance(1000);
    await rejectsWith(f.authorize(f.bank, principal, 'tenant.read'), 'unauthenticated', 'principal_expired');
  });

  it('scopes cover exact names and whole branches, never more', () => {
    const cases: [string[], string, boolean][] = [
      [['action:orders.cancel'], 'action:orders.cancel', true],
      [['action:orders.cancel'], 'action:orders.cancel.all', false],
      [['action:orders.*'], 'action:orders.cancel', true],
      [['action:orders.*'], 'action:orders', false],
      [['action:orders.*'], 'action:orders-admin.cancel', false],
      [['action:orders.*'], 'action:ordersx.cancel', false],
      [['action:*'], 'action:anything.at.all', true],
      [['action:*'], 'knowledge:read', false],
      [['knowledge:*', 'action:a.b'], 'action:a.b', true],
      [['action:orders.*'], 'action:orders.*', false],
      [['action:*'], 'action:*', false],
      [['*'], 'action:orders.cancel', false],
      [['action:'], 'action:', false],
      [[], 'action:orders.cancel', false],
    ];
    for (const [granted, required, expected] of cases) assert.equal(scopeAllows(granted, required), expected, `${granted.join(',')} / ${required}`);
    assert.deepEqual([...permissionsOf(['customer', 'nonsense'])], ['chat.use']);
  });

  it('roles are assigned inside one tenant, by someone else, and recorded', async () => {
    const f = fixture();
    const subject = { kind: 'staff' as const, id: 'staff-alice' };
    await f.roles.assign(f.bank, { subject, roles: ['risk', 'risk', 'auditor'], by: ADMIN });
    assert.deepEqual((await f.roles.assignment(f.bank, subject))?.roles, ['risk', 'auditor']);
    assert.equal(await f.roles.assignment(f.hotel, subject), undefined);
    await rejectsWith(f.roles.assign(f.bank, { subject, roles: ['tenant_admin'], by: staffOf(BANK, 'staff-alice', ['security']) }), 'forbidden', 'own_roles');
    await rejectsWith(f.roles.assign(f.bank, { subject, roles: ['tenant_admin'], by: staffOf(BANK, 'api-key:k1', ['security'], { kind: 'service', responsible: subject }) }), 'forbidden', 'own_roles');
    await rejectsWith(f.roles.assign(f.bank, { subject: { kind: 'staff', id: 'staff-bob' }, roles: ['auditor'], by: staffOf(BANK, 'staff-alice', ['risk']) }), 'forbidden', 'permission_missing');
    await rejectsWith(f.roles.assign(f.bank, { subject, roles: ['platform:owner'], by: ADMIN }), 'validation_failed');
    await rejectsWith(f.roles.assign(f.bank, { subject, roles: ['root'], by: ADMIN }), 'validation_failed');
    await rejectsWith(f.roles.assign(f.bank, { subject: { kind: 'customer', id: 'cust-7' }, roles: ['auditor'], by: ADMIN }), 'validation_failed');
    assert.deepEqual((await f.roles.assignment(f.bank, subject))?.roles, ['risk', 'auditor']);
    assert.deepEqual(f.ledger.types(), ['identity.roles.assigned', 'identity.access.denied', 'identity.access.denied', 'identity.access.denied']);
    f.ledger.failing = () => true;
    await rejectsWith(f.roles.assign(f.bank, { subject, roles: [], by: ADMIN }), 'unavailable');
    assert.deepEqual((await f.roles.assignment(f.bank, subject))?.roles, ['risk', 'auditor'], 'nothing changes that could not be recorded');
  });
});

describe('agent identity', () => {
  it('an agent acts as its registration says and as nothing else', async () => {
    const f = fixture();
    await f.agents.register(f.bank, { id: 'orders', displayName: 'Orders', scopes: ['action:orders.*'], by: ADMIN });
    const agent = await f.agents.principalOf(f.bank, 'orders');
    assert.deepEqual([agent.kind, agent.id, agent.tenantId, agent.roles, agent.scopes], ['agent', 'orders', BANK, [], ['action:orders.*']]);
    await f.authorize(f.bank, agent, 'action:orders.refund');
    await rejectsWith(f.authorize(f.bank, agent, 'action:payments.send'), 'forbidden', 'scope_missing');
    await rejectsWith(f.authorize(f.bank, agent, 'config.propose'), 'forbidden', 'agents_hold_scopes_only');
    await rejectsWith(f.authorize(f.hotel, agent, 'action:orders.refund'), 'forbidden', 'other_tenant');
  });

  it('an agent that is not registered, is disabled or belongs to another tenant has no identity', async () => {
    const f = fixture();
    await rejectsWith(f.agents.principalOf(f.bank, 'orders'), 'forbidden', 'agent_unknown');
    await f.agents.register(f.bank, { id: 'orders', displayName: 'Orders', scopes: [], by: ADMIN });
    assert.deepEqual((await f.agents.principalOf(f.bank, 'orders')).scopes, [], 'registered without scopes, it may do nothing');
    await rejectsWith(f.agents.principalOf(f.hotel, 'orders'), 'forbidden', 'agent_unknown');
    await f.agents.register(f.bank, { id: 'orders', displayName: 'Orders', scopes: ['action:*'], status: 'disabled', by: ADMIN });
    await rejectsWith(f.agents.principalOf(f.bank, 'orders'), 'forbidden', 'agent_disabled');
    await rejectsWith(f.agents.principalOf(f.bank, '../x'), 'forbidden', 'agent_unknown');
    for (const bad of [{ id: 'Orders' }, { id: '' }, { scopes: ['all'] }, { displayName: '' }, { status: 'paused' }]) {
      await rejectsWith(f.agents.register(f.bank, { id: 'orders', displayName: 'Orders', scopes: [], by: ADMIN, ...bad } as never), 'validation_failed', undefined, JSON.stringify(bad));
    }
    assert.ok(f.ledger.types().includes('identity.agent.refused') && f.ledger.types().includes('identity.agent.registered'));
  });
});
