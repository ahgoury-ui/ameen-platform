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
  return Object.fromEntries((action.fields ?? []).map(({ name, kind, choices }) => [name, kind === 'choice' ? (choices?.[0] ?? '') : kind === 'number' ? '1' : kind === 'flag' ? 'true' : kind === 'json' || kind === 'file' ? '{}' : starts[name] || 'something']));
}

test('the console and the table of endpoints say the same', async (t) => {
  const world = await adminWorld(t, {});
  const { routes } = world.server.modules.controlPlane;
  const known = new Map(routes.map((route) => [named(route), route]));
  const used = new Set<string>(['GET /me', 'GET /platform/me']);
  for (const screen of SCREENS) {
    for (const block of screen.blocks) {
      for (const read of [...(block.kind === 'ask' ? [] : [block.read]), ...actionsOf(block).flatMap((action) => [action, ...(action.first ? [action.first] : [])])]) {
        const route = known.get(named(read));
        assert.ok(route, `${screen.id}/${block.id} names ${named(read)}, which is no endpoint`);
        assert.equal(route.level, screen.level);
        used.add(named(read));
      }
      if (block.kind === 'list') for (const { name } of block.filters ?? []) assert.ok(Object.hasOwn(known.get(named(block.read))?.input ?? {}, name), `${block.id} filters by ${name}`);
      for (const action of actionsOf(block)) {
        const input = known.get(named(action))?.input ?? {};
        // Values that come from a row or from what was read first are there as the API gives them.
        const context = contextOf({ id: 'x', version: 'x', purpose: 'x', value: 'x', issuer: 'x', audience: 'x', before: 'x', subject: { kind: 'x', id: 'x' } }, { version: 1, tenant: {}, damage: { state: {} } }, { digest: 'x' });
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
  // Roles change by the row itself, and the agent is registered under the id that was typed.
  await does('demo-admin', find('roles', 'people', 'change'), { roles: 'engineer', disabled: '' }, { subject: { kind: 'staff', id: 'demo-alice' }, roles: ['risk'] });
  assert.equal(at(await does('demo-admin', find('agents', 'agents', 'register'), { id: 'partner', displayName: 'Partner', scopes: 'action:orders.*\n' }), 'agent.scopes.0'), 'action:orders.*');
});
