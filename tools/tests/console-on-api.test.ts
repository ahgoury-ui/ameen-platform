/** The console against the API it is for: every endpoint it names is one, every endpoint has a place in it, and what it sends is what is taken. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { accessOf, endpointsOf, isReadOnly, screensFor, type Me } from '../../apps/console/src/allowed.js';
import { createApi, type Api } from '../../apps/console/src/api.js';
import { at, type Action, type Block, type Json, type Read, type Row, type Screen } from '../../apps/console/src/definition.js';
import { contextOf, pathFor, requestOf, startsOf } from '../../apps/console/src/form.js';
import { SCREENS } from '../../apps/console/src/screens/index.js';
import { inputOf } from '../../apps/console/src/ui/BlockView.js';
import { PLATFORM_STAFF, TENANT_STAFF } from '../lib/demo-staff.mjs';
import { PLATFORM, adminWorld, type AdminWorld } from './admin-helpers.js';
import { SETTINGS, furnish, reply } from './admin-tenant.js';

const SHOP = 'demo-shop';
const actionsOf = (block: Block): readonly Action[] => [...(block.actions ?? []), ...(block.kind === 'list' ? (block.rowActions ?? []) : [])];
const named = ({ method, path }: Read): string => `${method} ${path}`;

/** The console's own way to the API, signed in as one person. */
const apiOf = (world: AdminWorld, where: string, who: string): Api =>
  createApi(async (address, init = {}) => {
    const path = String(address);
    const answer = path.startsWith('/admin/api/')
      ? await world.ask(where, who, path.slice('/admin/api'.length), { ...(init.body === undefined || init.body === null ? {} : { body: JSON.parse(init.body as string) }), method: init.method ?? 'GET' })
      : await world.call(SHOP, path, { method: 'GET' });
    return new Response(answer.text, { status: answer.status });
  });

/** Something of the right kind in every field. */
function filled(action: Action): Record<string, string> {
  const starts = startsOf(action.fields ?? [], {});
  return Object.fromEntries((action.fields ?? []).map(({ name, kind, choices }) => [name, kind === 'choice' ? (choices?.[0] ?? '') : kind === 'number' ? '1' : kind === 'flag' ? 'true' : kind === 'figures' ? '{"1-0-0":{"text":"300","is":"right"}}' : kind === 'document' ? '{"name":"a.md","content":"x"}' : kind === 'json' || kind === 'file' ? '{}' : starts[name] || 'something']));
}

test('the console and the table of endpoints say the same', async (t) => {
  const world = await adminWorld(t, {});
  const { routes } = world.server.modules.controlPlane;
  const known = new Map(routes.map((route) => [named(route), route]));
  // The pictures beside a text are asked for by the view that shows them (ui/Pictures.tsx).
  // The effect of a change is made by the view that shows it (ui/rules/EffectView.tsx).
  const used = new Set<string>(['GET /me', 'GET /platform/me', 'GET /knowledge/sources/:id/page', 'POST /changes/:id/effect']);
  for (const screen of SCREENS) {
    for (const block of screen.blocks) {
      for (const read of [...(block.kind === 'ask' ? [] : [block.read]), ...actionsOf(block).flatMap((action) => [action, ...(action.first ? [action.first] : []), ...(action.check ? [action.check] : [])])]) {
        const route = known.get(named(read));
        assert.ok(route, `${screen.id}/${block.id} names ${named(read)}, which is no endpoint`);
        assert.equal(route.level, screen.level);
        used.add(named(read));
      }
      if (block.kind === 'list') for (const { name } of block.filters ?? []) assert.ok(Object.hasOwn(known.get(named(block.read))?.input ?? {}, name), `${block.id} filters by ${name}`);
      for (const action of actionsOf(block)) {
        const input = known.get(named(action))?.input ?? {};
        // Values that come from a row or from what was read first are there as the API gives them.
        const context = contextOf({ id: 'x', version: 1, versions: { web: 1, access: 1 }, exchanger: 'x', settings: {}, status: 'active', purpose: 'x', value: 'x', issuer: 'x', audience: 'x', before: 'x', next: 'shadow', subject: { kind: 'x', id: 'x' } }, { version: 1, tenant: {}, damage: { state: {} }, run: { approval: { digest: 'x' } } }, { digest: 'x' });
        const request = requestOf(action, filled(action), context);
        assert.ok('input' in request, `${screen.id}/${action.id}: ${JSON.stringify(request)}`);
        for (const name of Object.keys(request.input)) assert.ok(Object.hasOwn(input, name), `${screen.id}/${action.id} sends ${name}`);
        for (const [name, kind] of Object.entries(input)) assert.ok(kind.endsWith('?') || Object.hasOwn(request.input, name), `${screen.id}/${action.id} leaves out ${name}`);
      }
    }
  }
  assert.deepEqual([...known.keys()].filter((one) => !used.has(one)), [], 'every endpoint can be reached from the console');
});

test('each member of staff sees only what answers, and the auditor nothing that changes anything', async (t) => {
  const world = await adminWorld(t, {});
  const endpoints = endpointsOf(await apiOf(world, SHOP, 'demo-auditor').description());
  const screensOf = async (where: string, who: string): Promise<{ readonly api: Api; readonly screens: readonly Screen[] }> => {
    const api = apiOf(world, where, who);
    const me = (await api.call('GET', where === PLATFORM ? '/platform/me' : '/me')) as unknown as Me;
    return { api, screens: screensFor(SCREENS, where === PLATFORM ? 'platform' : 'tenant', accessOf(endpoints, me)) };
  };
  const people = [...TENANT_STAFF.map(({ id }) => [SHOP, id] as const), ...PLATFORM_STAFF.map(({ id }) => [PLATFORM, id] as const)];
  for (const [where, who] of people) {
    const { api, screens } = await screensOf(where, who);
    assert.ok(screens.length > 1, who);
    for (const { id, blocks } of screens) for (const block of blocks) if (block.kind !== 'ask') await api.call(block.read.method, block.read.path, inputOf(block, { typed: {} })).catch((error: Error) => assert.fail(`${who} ${id}/${block.id}: ${error.message}`));
    assert.equal(isReadOnly(screens), who.includes('auditor') || who === 'demo-operator', who);
  }
  const { screens } = await screensOf(SHOP, 'demo-auditor');
  assert.deepEqual(screens.map(({ id }) => id).sort(), SCREENS.filter(({ level }) => level === 'tenant').map(({ id }) => id).sort(), 'the auditor sees every section');
});

const rowOf = (answer: Json, id: string): Row => (at(answer, 'items') as readonly Row[]).find((one) => at(one, 'subject.id') === id || one['id'] === id || one['audience'] === id) as Row;

test('a form nobody changed changes nothing when it is sent, also about whoever is shut out', async (t) => {
  const world = await adminWorld(t, { settings: SETTINGS, server: { transport: async () => reply, environment: { 'demo-shop_KEY': 'very-secret-value' } } });
  await furnish(world);
  // The vectors of the document are made beside this, and count as use: not while two readings are compared.
  for (const end = Date.now() + 60_000; !(await world.ok(SHOP, 'demo-business', '/knowledge/sources')).items.every(({ byMeaning }: { readonly byMeaning: boolean }) => byMeaning); ) {
    assert.ok(Date.now() < end, 'the vectors are made');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  await world.put(SHOP, 'demo-admin', '/roles', { kind: 'staff', subject: 'shut-out', roles: ['risk'], disabled: true });
  await world.put(SHOP, 'demo-admin', '/agents', { id: 'shut-out', displayName: 'Out', scopes: ['action:orders.*'], disabled: true });
  const without = (value: Json): Json => JSON.parse(JSON.stringify(value, (key, inner: unknown) => (['version', 'versions', 'updatedAt', 'updatedBy'].includes(key) ? undefined : inner))) as Json;
  const tried: string[] = [];
  for (const [where, who, level] of [[SHOP, 'demo-admin', 'tenant'], [PLATFORM, 'demo-owner', 'platform']] as const) {
    const api = apiOf(world, where, who);
    for (const screen of SCREENS.filter((one) => one.level === level)) for (const block of screen.blocks) {
      // The wizard is no dialog: connect-console.test.ts.
      if (block.kind === 'ask' || block.kind === 'wizard') continue;
      const read = (): Promise<Json> => api.call(block.read.method, block.read.path, inputOf(block, { typed: {} }));
      for (const action of (block.kind === 'list' ? (block.rowActions ?? []) : (block.actions ?? [])).filter(({ method, path }) => method === 'PUT' && !path.endsWith('/switches'))) {
        const before = await read();
        const rows = block.kind === 'facts' ? [before as Row] : (at(before, 'items') as readonly Row[]);
        assert.ok(rows.length > 0, `${screen.id}/${block.id}: nothing to try it on`);
        for (const row of rows) {
          const first = action.first ? await api.call(action.first.method, pathFor(action.first.path, contextOf(row))) : undefined;
          const context = contextOf(row, first);
          const request = requestOf(action, { ...startsOf(action.fields ?? [], context), ...(action.fields?.some(({ name }) => name === 'reason') ? { reason: 'nothing changes' } : {}) }, context);
          assert.ok('path' in request, `${screen.id}/${action.id}: ${JSON.stringify(request)}`);
          // Nobody sets their own roles, changed or not.
          if (at(row, 'subject.id') === who) continue;
          await api.call(action.method, request.path, request.input).catch((error: Error) => assert.fail(`${screen.id}/${action.id}: ${error.message} ${JSON.stringify(request)}`));
        }
        assert.deepEqual(without(await read()), without(before), `${screen.id}/${action.id}`);
        tried.push(`${screen.id}/${action.id}`);
      }
    }
  }
  assert.deepEqual(tried.sort(), ['agents/change', 'models/set', 'roles/change', 'sign-in/change', 'tenant/access', 'tenant/web', 'tenants/edit']);
  assert.equal(rowOf(await apiOf(world, SHOP, 'demo-admin').call('GET', '/agents'), 'shut-out')['status'], 'disabled');
});

test('one person asks in the console, a second reads what it is about and decides, the first carries it out', async (t) => {
  const world = await adminWorld(t, {});
  const find = (screen: string, block: string, id: string): Action => {
    const found = SCREENS.find((one) => one.id === screen)?.blocks.find((one) => one.id === block);
    return actionsOf(found as Block).find((one) => one.id === id) as Action;
  };
  /** As the dialog does it: read first what is to be read first, then send what was typed. */
  const does = async (who: string, action: Action, typed: Record<string, string>, row?: Row): Promise<Json> => {
    const api = apiOf(world, SHOP, who);
    const first = action.first ? await api.call(action.first.method, pathFor(action.first.path, contextOf(row))) : undefined;
    const context = contextOf(row, first);
    const request = requestOf(action, { ...startsOf(action.fields ?? [], context), ...typed }, context);
    assert.ok('path' in request, JSON.stringify(request));
    return api.call(action.method, request.path, request.input);
  };
  const asked = await does('demo-business', find('packs', 'packs', 'propose'), { overlay: '{"format":1,"pack":"generic","packVersion":"1.0.0","actions":{"disable":["orders.get_invoice"]}}', reason: 'no invoices here' });
  const row = at(asked, 'change') as Row;
  await assert.rejects(does('demo-engineer', find('approvals', 'changes', 'decide'), { approve: 'yes' }, row), { status: 403 });
  assert.equal(at(await does('demo-risk', find('approvals', 'changes', 'decide'), { approve: 'yes' }, row), 'change.status'), 'approved');
  assert.equal(at(await does('demo-business', find('approvals', 'changes', 'apply'), {}, row), 'change.status'), 'applied');
  assert.deepEqual(at(await apiOf(world, SHOP, 'demo-auditor').call('GET', '/packs'), 'items.0.overlay.overlay.actions.disable'), ['orders.get_invoice']);
  // What a form starts with is of the right form, so that whoever changes one line of it gets no further than that line.
  const inForce = at(await apiOf(world, SHOP, 'demo-risk').call('GET', '/policies'), 'active.version') as string;
  const { version: stored, ...rules } = at(await does('demo-risk', find('policies', 'stored', 'store'), {}), 'ruleSet.content') as Row;
  const { version: _decides, ...decide } = at(await apiOf(world, SHOP, 'demo-risk').call('GET', `/policies/${inForce}`), 'ruleSet.content') as Row;
  assert.deepEqual([rules, stored !== inForce], [decide, true], 'it starts from the rules in force, under a name of its own');
  // Roles change by the row itself, and the agent is registered under the id that was typed.
  await does('demo-admin', find('roles', 'people', 'change'), { roles: 'engineer' }, rowOf(await apiOf(world, SHOP, 'demo-admin').call('GET', '/roles'), 'demo-alice'));
  assert.equal(at(await does('demo-admin', find('agents', 'agents', 'register'), { id: 'partner', displayName: 'Partner', scopes: 'action:orders.*\n' }), 'agent.scopes.0'), 'action:orders.*');
});
