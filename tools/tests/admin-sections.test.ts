/** Every section of the admin API over HTTP, with what each does to a tenant that is running. The last part says that no route was left out. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TransportReply } from '@ameen/action-gateway';
import { cryptoRegistry, sessionName, tenantScope, type JsonObject } from '@ameen/kernel';
import { PLATFORM, adminWorld, type Ask } from './admin-helpers.js';
import { ROOT } from './server-helpers.js';

const SHOP = 'demo-shop';
const PACK = join(ROOT, 'packs/generic');
const RULES = JSON.parse(readFileSync(join(PACK, 'rules.json'), 'utf8')) as JsonObject & { rules: JsonObject[] };
const CONNECTION = JSON.parse(readFileSync(join(PACK, 'connections/shop-system.json'), 'utf8')) as { operations: JsonObject; bindings: JsonObject[] };
const MINUTE = 60_000;

test('the sections of the admin API', async (t) => {
  let ahead = 0;
  const proven = new Map<string, string>();
  let system: () => Promise<TransportReply> = async () => Promise.reject(new Error('not reachable'));
  const world = await adminWorld(t, {
    settings: { apiKeyPeppers: ['env:PEPPER'], tokenServices: { main: { tokenEndpoint: 'https://93.184.215.14/token', clientId: 'ameen', audiences: ['orders'] } } },
    server: { clock: { now: () => Date.now() + ahead }, transport: async () => system(), txt: async (name) => [proven.get(name) ?? ''], environment: { PEPPER: Buffer.alloc(32, 7).toString('base64url') } },
  });
  const { controlPlane } = world.server.modules;
  const used = new Set<string>();
  /** As `world.ok`, and remembers which route it was. */
  const ok = async (who: string, path: string, body?: JsonObject, one: Ask = {}, where = SHOP): Promise<any> => {
    const method = one.method ?? (body === undefined ? 'GET' : 'POST');
    const [plain = ''] = path.split('?');
    const route = controlPlane.routes.filter((candidate) => candidate.method === method && new RegExp(`^${candidate.path.replace(/:[a-z]+/gi, '[^/]+')}$`).test(plain)).sort((a, b) => a.path.split(':').length - b.path.split(':').length)[0];
    assert.ok(route, `${method} ${plain} is no route`);
    used.add(`${route.method} ${route.path}`);
    return world.ok(where, who, path, { ...one, method, ...(body === undefined ? {} : { body }) });
  };
  const put = async (who: string, path: string, body: JsonObject, where = SHOP): Promise<any> => ok(who, path, where === SHOP ? await world.overSeen(where, who, path, body) : body, { method: 'PUT' }, where);
  const refused = async (status: number, who: string, path: string, body?: JsonObject, where = SHOP): Promise<string> => {
    const answer = await world.ask(where, who, path, body === undefined ? {} : { body });
    assert.equal(answer.status, status, `${who} ${path}: ${answer.text}`);
    return answer.text;
  };
  /** Asks, approves with somebody else, applies. */
  const change = async (maker: string, checker: string, path: string, body: JsonObject): Promise<any> => {
    const { change: asked } = await ok(maker, path, { reason: 'for the test', ...body });
    assert.equal(asked.status, 'pending');
    const { content, effect } = await ok(checker, `/changes/${asked.id}`);
    assert.ok(content?.parts?.length > 0 || (content !== undefined && 'current' in content && 'wanted' in content && JSON.stringify(content.current) !== JSON.stringify(content.wanted)), `${asked.kind}: whoever decides sees what would be put in force`);
    if (effect?.state === 'missing') {
      assert.match(await refused(409, checker, `/changes/${asked.id}/decision`, { approve: true }), /effect_missing/);
      assert.ok((await ok(checker, `/changes/${asked.id}/effect`, {})).effect.requests > 0);
    }
    await ok(checker, `/changes/${asked.id}/decision`, { approve: true, note: 'seen' });
    const { change: done } = await ok(maker, `/changes/${asked.id}/apply`, {});
    assert.equal(done.status, 'applied', JSON.stringify(done));
    return done;
  };
  const customer = world.token(SHOP, 'cust-1');

  await t.test('session, tenant and switches: the kill switch stops the next message, and staff can still let go of it', async () => {
    const me = await ok('demo-operations', '/me');
    assert.deepEqual([me.id, me.tenantId, me.roles], ['demo-operations', SHOP, ['operations']]);
    assert.equal((await ok('demo-admin', '/tenant')).tenant.id, SHOP);
    await put('demo-admin', '/tenant/web', { settings: { origins: ['https://www.demo-shop.example'], timeZone: 'Asia/Riyadh', limits: {} } });
    assert.equal((await ok('demo-admin', '/tenant')).web.timeZone, 'Asia/Riyadh');
    // What customers see at the top of the chat. It is text and a color, and nothing that could be a style or a mark-up.
    await put('demo-admin', '/tenant/web', { settings: { origins: ['https://www.demo-shop.example'], timeZone: 'Asia/Riyadh', limits: {}, brand: { name: ' Mira ', color: '#0B5C8A' } } });
    assert.deepEqual((await world.call(SHOP, '/v1/disclosure', { body: {} })).json.brand, { name: 'Mira', color: '#0b5c8a' });
    for (const brand of [{ name: '' }, { name: 'a\nb' }, { name: 'x'.repeat(61) }, { name: 'a', color: 'red' }, { name: 'a', color: '#0b5c8a;}' }, { name: 'a', logo: 'x' }, 'a']) assert.equal((await world.ask(SHOP, 'demo-admin', '/tenant/web', { method: 'PUT', body: await world.overSeen(SHOP, 'demo-admin', '/tenant/web', { settings: { origins: [], limits: {}, brand } as JsonObject }) })).status, 400, JSON.stringify(brand));
    await put('demo-admin', '/tenant/access', { anonymousCustomers: false });
    assert.equal((await world.call(SHOP, '/v1/disclosure', { body: {} })).status, 401);
    await put('demo-admin', '/tenant/access', { anonymousCustomers: true });
    const session = await world.session(SHOP, customer);
    await put('demo-operations', '/switches', { mode: 'stopped', reason: 'something is wrong' });
    assert.notEqual((await world.say(SHOP, session, 'what time do you open', { token: customer })).json.status, 'answered');
    assert.equal((await ok('demo-auditor', '/switches')).mode, 'stopped');
    await put('demo-operations', '/switches', { mode: 'normal', reason: 'it was nothing' });
    assert.equal((await world.say(SHOP, session, 'where is my order DS-20417?', { token: customer })).json.status, 'answered');
  });

  await t.test('keys: the secret is shown once and never again, a rotated key overlaps, a key of a disabled service stops', async () => {
    const issued = await ok('demo-security', '/keys', { name: 'website', roles: ['service'] });
    assert.match(issued.secret, /^amk_|^[a-z]/);
    const { items } = await ok('demo-auditor', '/keys');
    assert.equal(items.length, 1);
    const authenticates = async (secret: string): Promise<string> => {
      const { SecretValue, tenantScope } = await import('@ameen/kernel');
      return world.server.modules.identity.authenticate(tenantScope(SHOP), { kind: 'api_key', key: new SecretValue(secret) }).then(({ id }) => id, (error: { code: string }) => error.code);
    };
    assert.match(await authenticates(issued.secret), /^api-key:/);
    const rotated = await ok('demo-security', `/keys/${issued.key.id}/rotate`, { overlapHours: 1 });
    assert.notEqual(rotated.secret, issued.secret);
    assert.match(await authenticates(issued.secret), /^api-key:/);
    const everything = [await ok('demo-security', '/keys'), await ok('demo-privacy', '/audit?limit=100'), world.log].map((one) => JSON.stringify(one)).join();
    for (const { secret } of [issued, rotated]) assert.equal(everything.includes(secret) || everything.includes(secret.slice(-20)), false, 'the secret is in no list, record or log line');
    assert.equal((await world.server.modules.store.storage.kv.list((await import('@ameen/kernel')).tenantScope(SHOP), 'identity.api-keys')).items.every(({ value }) => JSON.stringify(value).includes('"kid":"pepper-')), true, 'hashed with the operator\'s secret');
    await put('demo-admin', '/roles', { kind: 'staff', subject: 'demo-security', disabled: true });
    assert.notEqual((await authenticates(rotated.secret)).slice(0, 8), 'api-key:', 'whoever answers for the key is gone');
    await put('demo-admin', '/roles', { kind: 'staff', subject: 'demo-security', roles: [] });
    assert.notEqual((await authenticates(rotated.secret)).slice(0, 8), 'api-key:', 'nobody is let back in by a request that does not say so');
    await put('demo-admin', '/roles', { kind: 'staff', subject: 'demo-security', disabled: false });
    await ok('demo-security', `/keys/${issued.key.id}/revoke`, {});
    assert.equal(await authenticates(issued.secret), 'unauthenticated');
    await refused(403, 'demo-security', '/keys', { name: 'x', roles: ['tenant_admin'] });
  });

  await t.test('identity: two people of the tenant bind a host they can prove and set an issuer, with nobody of the operator', async () => {
    const host = 'help.demo-shop.example';
    const { challenge } = await ok('demo-admin', '/hosts/challenge', { host });
    const { change: early } = await ok('demo-admin', '/hosts/changes', { action: 'bind', host, reason: 'our own name' });
    await ok('demo-security', `/changes/${early.id}/decision`, { approve: true });
    await refused(409, 'demo-admin', `/changes/${early.id}/apply`, {});
    assert.equal((await ok('demo-security', '/hosts')).items.includes(host), false, 'approved, but not shown to be theirs');
    proven.set(challenge.record, challenge.value);
    await change('demo-admin', 'demo-security', '/hosts/changes', { action: 'bind', host });
    assert.ok((await ok('demo-security', '/hosts')).items.includes(host));
    await change('demo-admin', 'demo-security', '/hosts/changes', { action: 'unbind', host });
    const agents = { issuer: 'https://agents.demo-shop.example', audiences: ['shop'], algorithms: ['EdDSA'], jwks: world.staff.issuer(SHOP).jwks, subjectKind: 'external_agent' } as unknown as JsonObject;
    await change('demo-security', 'demo-admin', '/issuers/changes', { config: agents });
    assert.equal((await ok('demo-auditor', '/issuers')).items.length, 3);
    await change('demo-security', 'demo-admin', '/issuers/changes', { remove: agents['issuer'] as string });
    await put('demo-security', '/exchanges', { audience: 'orders', exchanger: 'token-service', settings: { service: 'main' } });
    assert.equal((await ok('demo-auditor', '/exchanges')).items[0].audience, 'orders');
    await ok('demo-security', '/exchanges/remove', { audience: 'orders' });
    assert.equal((await ok('demo-auditor', '/exchanges')).items.length, 0);
  });

  await t.test('roles and agents: given, seen and taken away; nobody gives what they do not hold', async () => {
    await put('demo-admin', '/roles', { kind: 'staff', subject: 'new-colleague', roles: ['auditor'] });
    const { items, catalogue } = await ok('demo-auditor', '/roles');
    assert.ok(items.some((one: any) => one.subject.id === 'new-colleague' && one.roles.includes('auditor')) && catalogue.length > 5);
    assert.equal((await world.ask(SHOP, 'demo-security', '/roles', { method: 'PUT', body: { kind: 'staff', subject: 'new-colleague', roles: ['tenant_admin'], version: items.find((one: any) => one.subject.id === 'new-colleague').version } })).status, 403);
    await put('demo-admin', '/agents', { id: 'partner-agent', displayName: 'Partner', scopes: ['action:orders.*'] });
    assert.deepEqual((await ok('demo-auditor', '/agents')).items.find((one: any) => one.id === 'partner-agent').scopes, ['action:orders.*']);
    await put('demo-admin', '/agents', { id: 'partner-agent', displayName: 'Partner', disabled: true });
    await put('demo-admin', '/agents', { id: 'partner-agent', displayName: 'Partner of ours' });
    const agent = (await ok('demo-auditor', '/agents')).items.find((one: any) => one.id === 'partner-agent');
    assert.deepEqual([agent.status, agent.scopes, agent.displayName], ['disabled', ['action:orders.*'], 'Partner of ours'], 'what is not said stays as it is');
  });

  await t.test('packs: an overlay of two people changes what a customer can do, and it is tried on every version', async () => {
    await change('demo-business', 'demo-risk', '/overlays/changes', { overlay: { format: 1, pack: 'generic', packVersion: '1.0.0', actions: { disable: ['orders.get_invoice'] } } });
    const { items: [pack] } = await ok('demo-business', '/packs');
    assert.deepEqual([pack.id, pack.fit.versions], ['generic', [{ version: '1.0.0', fits: true }]]);
    assert.equal((await ok('demo-auditor', '/overlays/proposals')).items.length, 1);
    assert.equal((await ok('demo-business', '/actions')).items.some((one: any) => one.id === 'orders.get_invoice'), false);
    await refused(400, 'demo-business', '/overlays/changes', { reason: 'try', overlay: { format: 1, pack: 'generic', packVersion: '1.0.0', actions: { disable: ['no.such'] } } });
  });

  await t.test('connectors and actions: a customer\'s question goes to the tenant\'s own system once two people have connected it', async () => {
    const connector = { id: 'shop-system', kind: 'rest', displayName: 'Shop', region: 'local', location: 'https://93.184.215.14/api', readOnly: false, enabled: true, settings: { operations: CONNECTION.operations } };
    await change('demo-engineer', 'demo-risk', '/connectors/changes', { connector });
    for (const { actionId, operation, argumentMapping, resultMapping } of CONNECTION.bindings.filter((one) => one['actionId'] !== 'orders.get_invoice')) {
      await change('demo-engineer', 'demo-risk', '/bindings/changes', { binding: { actionId, version: '1', source: 'tenant', target: { kind: 'connector', ref: 'shop-system', operation }, argumentMapping, resultMapping, approval: { state: 'pending' }, secrets: {} } as unknown as JsonObject });
    }
    assert.equal((await ok('demo-auditor', '/connectors')).items[0].id, 'shop-system');
    assert.equal((await ok('demo-auditor', '/bindings')).items.length, 3);
    system = async () => ({ status: 200, headers: { 'content-type': 'application/json' }, body: new TextEncoder().encode('{"orders":[{"order":"DS-90001","state":"packed"}]}') });
    const session = await world.session(SHOP, customer);
    assert.match((await world.say(SHOP, session, 'track my order DS-90001', { token: customer })).json.text, /packed/);
  });

  await t.test('policies: a rule set decides once two people have said so', async () => {
    const wanted = { ...RULES, version: 'two-people', rules: [{ id: 'cancel-by-two', when: { field: 'action.id', op: 'eq', value: 'orders.cancel_order' }, effect: 'confirm', confirmation: { dualControl: true } }, ...RULES.rules] };
    const { from, start } = await ok('demo-auditor', '/policy-start');
    assert.deepEqual([from, start.rules], ['rules_in_force', RULES.rules]);
    assert.deepEqual((await ok('demo-risk', '/policies/check', { content: wanted })).issues, []);
    await ok('demo-risk', '/policies', { content: wanted });
    assert.equal((await ok('demo-risk', '/policies/effect', { content: wanted, days: 7 })).effect.period.days, 7);
    assert.equal((await ok('demo-auditor', '/policies/two-people')).ruleSet.version, 'two-people');
    await change('demo-risk', 'demo-admin', '/policies/two-people/changes', {});
    assert.equal((await ok('demo-auditor', '/policies')).active.version, 'two-people');
    await refused(409, 'demo-risk', '/policies/two-people/first', {});
  });

  await t.test('models and usage: one person takes away, two give back', async () => {
    const settings = { allowedRoutes: '*', budgets: 'unlimited', maxOutputTokens: 100 };
    const taken = await put('demo-engineer', '/models', { settings, reason: 'shorter answers' });
    assert.ok(taken.applied, JSON.stringify(taken));
    const wider = await put('demo-engineer', '/models', { settings: { allowedRoutes: '*', budgets: 'unlimited' }, reason: 'again' });
    assert.equal(wider.change.status, 'pending');
    await ok('demo-risk', `/changes/${wider.change.id}/decision`, { approve: true });
    await ok('demo-engineer', `/changes/${wider.change.id}/apply`, {});
    assert.equal((await ok('demo-business', '/models')).own.maxOutputTokens, undefined);
    assert.ok(Array.isArray((await ok('demo-auditor', '/usage?limit=5')).items));
    assert.equal((await ok('demo-business', '/costs?days=7')).complete, true);
    for (const days of [0, 91]) await refused(400, 'demo-business', `/costs?days=${days}`);
    assert.ok((await ok('demo-operations', '/quality')).total.answered > 0);
    assert.deepEqual((await ok('demo-auditor', '/quality/evaluations')).items, []);
  });

  await t.test('approvals: the maker cannot decide, a change is applied once, and what was rejected stays so', async () => {
    const { change: asked } = await ok('demo-engineer', '/connectors/changes', { reason: 'a second one', connector: { id: 'other', kind: 'rest', displayName: 'Other', region: 'local', location: 'https://93.184.215.14/x', readOnly: true, enabled: true, settings: { operations: CONNECTION.operations } } as unknown as JsonObject });
    await refused(403, 'demo-engineer', `/changes/${asked.id}/decision`, { approve: true });
    await refused(409, 'demo-engineer', `/changes/${asked.id}/apply`, {});
    const seen = await ok('demo-auditor', `/changes/${asked.id}`);
    assert.equal(seen.change.status, 'pending');
    assert.deepEqual([seen.content.current, seen.content.wanted.displayName], [null, 'Other'], 'who decides sees what it is about, not only its digest');
    await ok('demo-risk', `/changes/${asked.id}/decision`, { approve: false, note: 'no' });
    await refused(409, 'demo-engineer', `/changes/${asked.id}/apply`, {});
    const { items } = await ok('demo-auditor', '/changes?status=applied');
    await refused(409, 'demo-engineer', `/changes/${items[0].id}/apply`, {});
    await refused(404, 'demo-auditor', '/changes/chg_nothing');
  });

  await t.test('break-glass: used by one person, and on a list until another has looked at it', async () => {
    const { ruleSet } = await ok('demo-risk', '/policies', { content: { ...RULES, version: 'night', rules: RULES.rules } });
    const { change: asked } = await ok('demo-admin', `/policies/${ruleSet.version}/changes`, { reason: 'at night, alone' });
    const { grant } = await ok('demo-admin', '/break-glass', { kind: asked.kind, reason: 'nobody else is awake', minutes: 15 });
    assert.match(await refused(409, 'demo-admin', `/break-glass/${grant.id}/use`, { changeId: asked.id }), /effect_missing/);
    await ok('demo-admin', `/changes/${asked.id}/effect`, {});
    await ok('demo-admin', `/break-glass/${grant.id}/use`, { changeId: asked.id });
    await ok('demo-admin', `/changes/${asked.id}/apply`, {});
    assert.equal((await ok('demo-risk', '/break-glass?review=due')).items.length, 1);
    await refused(403, 'demo-admin', `/break-glass/${grant.id}/review`, { justified: true, note: 'it was me' });
    await ok('demo-risk', `/break-glass/${grant.id}/review`, { justified: true, note: 'seen in the log of the night' });
    assert.equal((await ok('demo-risk', '/break-glass?review=due')).items.length, 0);
    const { grant: other } = await ok('demo-admin', '/break-glass', { kind: asked.kind, reason: 'once more tonight', minutes: 15 });
    await ok('demo-admin', `/break-glass/${other.id}/close`, {});
    await change('demo-risk', 'demo-admin', '/policies/two-people/changes', {});
  });

  await t.test('conversations: how messages went, an action that waits for a second person, and a write nobody knows the end of', async () => {
    const session = await world.session(SHOP, customer);
    await world.say(SHOP, session, 'cancel order DS-20417', { token: customer });
    const { items: [held] } = await ok('demo-operations', '/held-actions');
    assert.equal(held.action.id, 'orders.cancel_order');
    assert.equal(held.args.order, 'DS-20417');
    const [masked] = (await ok('demo-auditor', '/held-actions')).items;
    assert.equal(JSON.stringify(masked).includes('cust-1') || JSON.stringify(masked).includes('DS-20417'), false, JSON.stringify(masked));
    // The connection breaks while the system works.
    system = async () => Promise.reject(new Error('gone'));
    const readings = async (): Promise<number> => (await world.ledger(SHOP, 'admin.personal_data.read')).filter(({ data }) => data['route'] === 'POST /held-actions/:id').length;
    assert.equal(await readings(), 0);
    const answered = await ok('demo-operations', `/held-actions/${held.id}`, { accepted: true });
    assert.equal(await readings(), 1, 'what the system answered can be about the customer');
    assert.notEqual(answered.outcome.status, 'executed');
    ahead += 10 * MINUTE;
    const { items: [lost] } = await ok('demo-operations', '/unfinished-actions');
    assert.equal(lost?.actionId, 'orders.cancel_order', JSON.stringify(answered));
    assert.equal((await world.server.caretaker.round()).unfinishedWrites, 1, 'and it raises an alert');
    assert.ok(world.log.some(({ event }) => event === 'actions.unfinished'));
    await refused(400, 'demo-operations', `/unfinished-actions/${lost.id}`, { carriedOut: true, note: 'x' });
    const { outcome } = await ok('demo-operations', `/unfinished-actions/${lost.id}`, { carriedOut: true, note: 'Seen in the shop system, cancelled at noon.' });
    assert.equal(outcome.status, 'executed');
    assert.equal((await ok('demo-operations', '/unfinished-actions')).items.length, 0);
    const { items } = await ok('demo-operations', '/conversations/search', { sessionId: session });
    assert.ok(items.length > 0);
    assert.equal(items[0].sessionId, sessionName(cryptoRegistry, SHOP, session), 'its id is a secret of the customer');
    const { items: seen } = await ok('demo-auditor', '/conversations/search', { limit: 5 });
    assert.ok(seen.every((one: any) => one.sessionId === '[masked]'));
    assert.ok((await world.ledger(SHOP, 'admin.personal_data.read')).some(({ data }) => data['what'] === 'conversations' && data['masked'] === true));
  });

  await t.test('consent: another text needs two people, and what one person agreed to can be looked up, on record', async () => {
    await ok('demo-privacy', '/consent/versions', { purpose: 'marketing', version: 'v1', texts: { en: 'May we write to you?', ar: 'هل يمكننا مراسلتك؟' } });
    await change('demo-privacy', 'demo-risk', '/consent/changes', { purpose: 'marketing', version: 'v1' });
    assert.equal((await ok('demo-auditor', '/consent')).items[0].status, 'active');
    assert.equal((await world.call(SHOP, '/v1/consent', { token: customer, body: { purpose: 'marketing', version: 'v1', granted: true } })).status, 200);
    const found = await ok('demo-privacy', '/consent/lookup', { subjectId: 'cust-1' });
    assert.equal(found.items.length, 1);
    const [read] = (await world.ledger(SHOP, 'admin.personal_data.read')).filter(({ data }) => data['what'] === 'consent');
    assert.equal(read?.data['person'], found.person);
    assert.equal(JSON.stringify(read).includes('cust-1'), false);
  });

  await t.test('data requests: opened, assigned, answered once with what is held, and rejected with a reason', async () => {
    const { request } = await ok('demo-privacy', '/data-requests', { subjectId: 'cust-1', type: 'access', channel: 'email' });
    await ok('demo-privacy', `/data-requests/${request.id}/assign`, { assignee: 'demo-privacy' });
    await ok('demo-privacy', `/data-requests/${request.id}/note`, { text: 'identity seen' });
    const list = JSON.stringify(await ok('demo-auditor', '/data-requests'));
    assert.equal(list.includes('cust-1') || list.includes('identity seen'), false, list);
    const done = await ok('demo-privacy', `/data-requests/${request.id}/fulfil`, {});
    assert.match(JSON.stringify(done), /marketing/);
    const { request: second } = await ok('demo-privacy', '/data-requests', { subjectId: 'cust-2', type: 'erasure', channel: 'web' });
    await ok('demo-privacy', `/data-requests/${second.id}/reject`, { reason: 'nobody of that name' });
    assert.equal((await ok('demo-privacy', '/data-requests?status=rejected')).items.length, 1);
  });

  await t.test('retention: a schedule of two people within what the packs ask, and it runs without anybody asking again', async () => {
    await refused(400, 'demo-privacy', '/retention/changes', { rules: { ledger: 30 }, reason: 'less' });
    await change('demo-privacy', 'demo-risk', '/retention/changes', { rules: { ledger: 2000 } });
    const { schedule, targets } = await ok('demo-auditor', '/retention');
    assert.equal(schedule.rules.ledger, 2000);
    assert.ok(targets.includes('ledger'));
    for (let n = 0; n < 100 && (await world.ledger(SHOP, 'retention.purged')).length === 0; n += 1) await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal((await world.ledger(SHOP, 'retention.purged')).length, 1);
  });

  await t.test('audit: the whole ledger page by page, newest first, and it verifies', async () => {
    const seen: number[] = [];
    for (let path = '/audit?limit=100'; path !== ''; ) {
      const page = await ok('demo-auditor', path);
      seen.push(...page.items.map((one: any) => one.sequence));
      path = page.before === undefined ? '' : `/audit?limit=100&before=${page.before}`;
    }
    assert.deepEqual(seen, Array.from({ length: seen.length }, (_, index) => (seen[0] as number) - index));
    assert.equal(seen.at(-1), 1);
    assert.equal((await ok('demo-auditor', '/audit/verify', {})).verification.ok, true);
  });

  await t.test('receipts: only those, newest first, a page at a time, however far apart they are', async () => {
    const all = (await world.server.modules.trust.ledger.read(tenantScope(SHOP), { limit: 1000 })).records.filter(({ kind }) => kind === 'receipt').map(({ sequence }) => sequence).reverse();
    assert.ok(all.length > 2);
    const seen: number[] = [];
    for (let path = '/receipts?limit=2'; path !== ''; ) {
      const page = await ok('demo-auditor', path);
      assert.ok(page.items.length <= 2 && page.items.every((one: any) => one.kind === 'receipt'));
      seen.push(...page.items.map((one: any) => one.sequence));
      path = page.before === undefined ? '' : `/receipts?limit=2&before=${page.before}`;
    }
    assert.deepEqual(seen, all);
  });

  await t.test('evidence: the frameworks with their gaps in numbers, one clause by clause, and the packs that were made', async () => {
    const { items } = await ok('demo-auditor', '/evidence/frameworks');
    assert.ok(items.length > 0 && items.every((one: any) => one.rows > 0 && Number.isInteger(one.fit.not_met) && Number.isInteger(one.mark.confirmed)));
    const { framework, controls } = await ok('demo-risk', `/evidence/frameworks/${items[0].id}`);
    assert.equal(framework.rows.length, items[0].rows);
    assert.ok(framework.rows.flatMap((row: any) => row.controls).every((id: string) => controls.some((one: any) => one.id === id)));
    assert.deepEqual((await ok('demo-auditor', '/evidence/packs')).items, []);
  });

  await t.test('configuration: taken out, compared, put into force by two, and taken back by two', async () => {
    const { bundle } = await ok('demo-admin', '/bundle/export', {});
    await put('demo-admin', '/tenant/web', { settings: { origins: [], timeZone: 'Asia/Dubai', limits: {} } });
    const { digest } = await ok('demo-admin', '/bundle', { bundle });
    assert.deepEqual((await ok('demo-admin', '/bundle/compare', { digest })).items.map((one: any) => one.part), ['channel']);
    await change('demo-admin', 'demo-admin-2', '/bundle/changes', { digest });
    assert.equal((await ok('demo-admin', '/tenant')).web.timeZone, 'Asia/Riyadh');
    await change('demo-admin', 'demo-admin-2', '/bundle/rollback', {});
    assert.equal((await ok('demo-admin', '/tenant')).web.timeZone, 'Asia/Dubai');
    assert.equal((await ok('demo-business', '/bundle/history')).items.length, 2);
    await ok('demo-engineer', '/bindings/revoke', { id: 'orders.track_order' });
    await ok('demo-engineer', '/connectors/revoke', { id: 'shop-system' });
  });

  await t.test('platform: tenants, releases, the switch of the deployment, and its own ledger', async () => {
    const at = (who: string, path: string, body?: JsonObject, one: Ask = {}) => ok(who, path, body, one, PLATFORM);
    assert.equal((await at('demo-operator', '/platform/me')).tenantId, PLATFORM);
    assert.deepEqual((await at('demo-operator', '/platform/tenants')).items.map((one: any) => one.id), [SHOP], 'the platform\'s own id is not on the list');
    const { tenant, version } = await at('demo-operator', `/platform/tenants/${SHOP}`);
    const { id: _id, createdAt: _createdAt, updatedAt: _updatedAt, ...record } = tenant;
    await at('demo-owner', `/platform/tenants/${SHOP}`, { tenant: { ...record, displayName: 'The shop' }, version }, { method: 'PUT' });
    assert.equal((await world.ask(PLATFORM, 'demo-owner', `/platform/tenants/${SHOP}`, { method: 'PUT', body: { tenant: record, version } })).status, 409, 'it was changed since');
    assert.equal((await at('demo-platform-auditor', `/platform/tenants/${SHOP}/ledger`)).damage.damaged, false);
    const { packs, items } = await at('demo-operator', '/platform/releases');
    assert.ok(packs.some((one: any) => one.id === 'generic'));
    assert.equal(items[0].overlays[0].versions[0].fits, true);
    await at('demo-owner', '/platform/switches', { mode: 'safe', reason: 'a try' }, { method: 'PUT' });
    assert.equal((await at('demo-operator', '/platform/switches')).mode, 'safe');
    await at('demo-owner', '/platform/switches', { mode: 'normal', reason: 'over' }, { method: 'PUT' });
    assert.ok((await at('demo-platform-auditor', '/platform/audit?limit=20')).items.some((one: any) => one.body.type === 'platform.mode.changed'));
    assert.equal((await at('demo-platform-auditor', '/platform/audit/verify', {})).verification.ok, true, 'the platform\'s requests, refusals and records are one whole ledger');
  });

  await t.test('no route was left out, but for those another test is about', () => {
    // Of trials: each of the five is asked over the API in trial-end.test.ts and trials.test.ts.
    const elsewhere = /^POST \/platform\/tenants\/:id\/(identity|export|erase|restore|plan|ledger\/recovery)$|\/platform\/(usage|plans|invoices|trials)| \/plan|\/platform\/changes|\/platform\/models|\/first$| \/(connect\/drafts|knowledge\/|models\/evidence|security-export|evidence\/packs$|archive|workflow-runs|handoff|cases|whatsapp|calls|voice)/;
    const missing = controlPlane.routes.map(({ method, path }) => `${method} ${path}`).filter((one) => !used.has(one) && !elsewhere.test(one));
    assert.deepEqual(missing, []);
  });
});
