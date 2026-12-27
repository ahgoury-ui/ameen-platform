/** What auditors see of the models of a deployment, over the admin API: the platform's of all, a tenant's of what concerns that tenant. */
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import type { PackOutcome } from '@ameen/evals';
import { cryptoRegistry, tenantScope } from '@ameen/kernel';
import { DEVELOPMENT_KEYS, createPackLoader } from '@ameen/packs';
import { RESERVED_TENANT, packIdentity } from '@ameen/server';
import { join } from 'node:path';
import { PACK_HOOKS } from '../../packs/hooks.js';
import { PLATFORM, adminWorld, type AdminWorld } from './admin-helpers.js';
import { modelWorld } from './model-routes.js';
import { ROOT } from './server-helpers.js';

const step = { by: { kind: 'staff', id: 'demo-owner' }, reason: 'demo-bank asked for it' } as const;

/** Two tenants with different packs, and a model on trial that passed with one case of a pack wrong in Arabic. */
async function onTrial(t: TestContext): Promise<AdminWorld & { readonly id: string; readonly report: string }> {
  const { config, fetcher } = modelWorld(t);
  const world = await adminWorld(t, { config, tenants: ['demo-shop', 'demo-bank'], server: { fetcher } });
  const { modelLife } = world.server.modules;
  const adopted = (await modelLife.list()).find(({ route }) => route === 'next');
  await modelLife.takeBack(adopted?.id ?? '', step);
  const { id } = await modelLife.register('next', 'now', step);
  const loader = createPackLoader({ trust: { keys: DEVELOPMENT_KEYS.filter(({ alg }) => cryptoRegistry.isAvailable(alg)), developmentKeys: 'accept' }, hooks: PACK_HOOKS });
  const outcomes = (await loader.loadAll(join(ROOT, 'packs'))).map((pack): PackOutcome => ({
    pack: packIdentity(pack), passed: true, problems: [],
    sets: [{ id: 'routing', kind: 'routing', threshold: 0.5, passed: 5, total: 6, byModel: 6, languages: { en: { passed: 3, total: 3 }, ar: { passed: 2, total: 3 } }, failed: [{ id: `${pack.id}-07`, optional: false, detail: 'chose something else', language: 'ar' }, { id: `${pack.id}-08`, optional: true, detail: 'not counted', language: 'en' }] }],
  }));
  const { reports } = await modelLife.check(id, async () => outcomes, step);
  await world.twoPeople(PLATFORM, 'demo-owner', 'demo-owner-2', `/platform/models/${id}/advance`, { to: 'shadow' });
  return { ...world, id, report: reports[0]?.id ?? '' };
}
const platformView = (world: AdminWorld): Promise<any> => world.ok(PLATFORM, 'demo-platform-auditor', '/platform/models/evidence');
const tenantView = (world: AdminWorld, tenant: string): Promise<any> => world.ok(tenant, 'demo-auditor', '/models/evidence');

test('the platform\'s auditor sees who decided, and what was found for each pack and language', async (t) => {
  const world = await onTrial(t);
  const { approvals, verdicts } = await platformView(world);
  assert.deepEqual(approvals.map(({ model, to, askedBy, approvedBy, carriedOutBy, report, signed }: any) => [model, to, askedBy.id, approvedBy.id, carriedOutBy.id, report, signed]), [['next-model', 'shadow', 'platform:demo-owner', 'platform:demo-owner-2', 'platform:demo-owner', world.report, 'valid']]);
  assert.deepEqual(verdicts.filter(({ pack }: any) => pack === 'generic').map(({ model, language, verdict, right, total, failedCases, current, signed }: any) => [model, language, verdict, right, total, failedCases, current, signed]), [
    ['next-model', 'ar', 'passed', 2, 3, ['routing/generic-07'], true, 'valid'], ['next-model', 'en', 'passed', 3, 3, [], true, 'valid'],
  ]);
  assert.ok(new Set(verdicts.map(({ pack }: any) => pack)).size >= 3, 'of every pack');
  const pages: string[] = [];
  for (let cursor: string | undefined; ;) {
    const page = await world.ok(PLATFORM, 'demo-platform-auditor', `/platform/models/evidence?limit=1${cursor === undefined ? '' : `&cursor=${cursor}`}`);
    pages.push(...page.verdicts.map(({ id }: any) => id));
    if (page.cursor === undefined) break;
    cursor = page.cursor;
  }
  assert.deepEqual(pages, verdicts.map(({ id }: any) => id), 'page by page the same');
});

test('a tenant\'s auditor sees its own packs and models, and nothing of others or of the operator\'s people', async (t) => {
  const world = await onTrial(t);
  const [shop, bank] = [await tenantView(world, 'demo-shop'), await tenantView(world, 'demo-bank')];
  assert.deepEqual(shop.models.map(({ model, stage, answers }: any) => [model, stage, answers]), [['next-model', 'shadow', false], ['next-model', 'withdrawn', false], ['now-model', 'adopted', true]]);
  assert.equal(typeof shop.models[0].shadowAt, 'string');
  assert.equal(shop.mayProposeChanges, false);
  assert.deepEqual(shop.verdicts.map(({ pack, language, failedCases }: any) => [pack, language, failedCases]), [['generic', 'ar', ['routing/generic-07']], ['generic', 'en', []]]);
  assert.deepEqual([...new Set(bank.verdicts.map(({ pack }: any) => pack))], ['bank']);
  assert.doesNotMatch(JSON.stringify(shop), /demo-bank|demo-owner|bank-07|hospitality|asked for it|chose something/);
  assert.doesNotMatch(JSON.stringify(bank), /demo-shop|demo-owner|generic|hospitality|asked for it/);
});

test('a report that was changed in the store is said not to be valid, and what was put into it is shown to nobody', async (t) => {
  const world = await onTrial(t);
  const { documents } = world.server.modules.store.storage;
  const scope = tenantScope(RESERVED_TENANT);
  const { value, version } = (await documents.get(scope, 'models.reports', world.report)) as any;
  const forged = structuredClone(value);
  forged.report.packs[0].sets[0].failed = [];
  forged.report.packs[0].pack.id = 'forged-pack';
  await documents.put(scope, 'models.reports', world.report, forged, { ifVersion: version });
  const all = await platformView(world);
  assert.deepEqual(all.verdicts, [{ id: world.report, model: 'next-model', route: 'next', report: world.report, signed: 'not_valid' }]);
  assert.deepEqual(all.approvals.map(({ signed }: any) => signed), ['not_valid']);
  const { verdicts } = await tenantView(world, 'demo-shop');
  assert.deepEqual(verdicts.map(({ signed, pack }: any) => [signed, pack]), [['not_valid', undefined]]);
  const { signed, valid } = await world.ok(PLATFORM, 'demo-platform-auditor', `/platform/models/reports/${world.report}`);
  assert.deepEqual([signed, valid], ['not_valid', false]);
});
