/**
 * Demo tenants for a server that is running: made through the platform's own interfaces, as an
 * operator would, with a sign-in anybody can use. For demonstrations, the end-to-end script and
 * tests. It refuses a server in production, and nothing under packages/ knows of it.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { BINDING_KIND, CONNECTOR_KIND } from '@ameen/action-gateway';
import { cryptoRegistry, platformScope, tenantScope, withTenant } from '@ameen/kernel';

/** @typedef {import('@ameen/server').Modules} Modules */
/** @typedef {import('@ameen/kernel').Principal} Principal */

/** The pack of each demo tenant. The clinic runs on the general pack until it has one of its own. */
export const DEMO_TENANTS = Object.freeze({ 'demo-bank': 'bank', 'demo-hotel': 'hospitality', 'demo-shop': 'generic', 'demo-clinic': 'generic' });

const DEMO_ID = /^demo-[a-z0-9][a-z0-9-]{0,40}$/;

/**
 * The demo tenants of a directory of packs, each with its pack: those above whose pack is there, and
 * those that a pack names itself (`demoTenants` in its `pack.json`). What a pack names is its own, so
 * the clinic above goes to a pack that names it.
 * @param {string} directory
 * @returns {Readonly<Record<string, string>>}
 */
export function demoTenantsIn(directory) {
  const ids = readdirSync(directory, { withFileTypes: true }).filter((entry) => entry.isDirectory() && existsSync(join(directory, entry.name, 'pack.json'))).map(({ name }) => name).sort();
  /** @type {Record<string, string>} */
  const named = {};
  const packs = new Set();
  for (const name of ids) {
    const { id, demoTenants = [] } = JSON.parse(readFileSync(join(directory, name, 'pack.json'), 'utf8'));
    packs.add(id);
    for (const tenant of demoTenants) {
      if (typeof tenant !== 'string' || !DEMO_ID.test(tenant)) throw new Error(`packs/${name}/pack.json: a demo tenant is named demo-<name>, and ${String(tenant).slice(0, 64)} is not`);
      if (Object.hasOwn(named, tenant) && named[tenant] !== id) throw new Error(`${tenant} is the demo tenant of both ${named[tenant]} and ${id}`);
      named[tenant] = id;
    }
  }
  return Object.freeze({ ...Object.fromEntries(Object.entries(DEMO_TENANTS).filter(([, pack]) => packs.has(pack))), ...named });
}

const AUDIENCE = 'ameen-demo';
/** @param {string} tenant */
const issuerOf = (tenant) => `https://sign-in.${tenant}.example`;
/** @param {string} text */
const encoded = (text) => Buffer.from(text).toString('base64url');

/**
 * A key of a demo issuer, and tokens signed with it.
 * @param {string} kid
 */
export function createDemoKey(kid) {
  const pair = cryptoRegistry.generateSigningKeyPair('ed25519', { kid });
  // An Ed25519 public key in SPKI form is 12 bytes of header and the 32 bytes of the key.
  const x = Buffer.from(cryptoRegistry.exportPublicKey(pair.publicKey).spki, 'base64url').subarray(12).toString('base64url');
  return Object.freeze({
    jwks: { keys: [{ kty: 'OKP', crv: 'Ed25519', x, kid }] },
    /** A token of an hour. @param {Record<string, unknown>} claims */
    token(claims) {
      const now = Math.floor(Date.now() / 1000);
      const input = `${encoded(JSON.stringify({ alg: 'EdDSA', typ: 'JWT', kid }))}.${encoded(JSON.stringify({ iat: now, exp: now + 3600, ...claims }))}`;
      return `${input}.${cryptoRegistry.sign(pair.privateKey, input).value}`;
    },
  });
}

/** Signs customers of the demo tenants in: an issuer with a key of its own. */
export function createDemoSignIn() {
  const key = createDemoKey('demo-sign-in');
  return Object.freeze({
    /** @param {string} tenant */
    issuer: (tenant) => ({ issuer: issuerOf(tenant), audiences: [AUDIENCE], algorithms: ['EdDSA'], jwks: key.jwks, subjectKind: 'customer', labelClaim: 'groups', labelMap: { members: 'members' } }),
    /**
     * A token of an hour for one customer. With the claim `groups: ['members']` documents for members are theirs to read.
     * @param {string} tenant
     * @param {string} customer
     * @param {Record<string, unknown>} [claims]
     */
    token: (tenant, customer, claims = {}) => key.token({ iss: issuerOf(tenant), aud: AUDIENCE, sub: customer, ...claims }),
  });
}

/**
 * @param {string} id
 * @param {string} tenant
 * @param {readonly string[]} roles
 * @returns {Principal}
 */
export function demoStaff(id, tenant, roles) {
  return { kind: 'staff', id, tenantId: /** @type {import('@ameen/kernel').TenantId} */ (tenant), authLevel: 'authenticated', roles, scopes: [], authenticatedAt: new Date().toISOString() };
}

/**
 * @typedef {object} SeedOptions
 * @property {string} tenant
 * @property {string} pack
 * @property {ReturnType<typeof createDemoSignIn>} signIn
 * @property {readonly string[]} [origins] sites that may embed the widget
 * @property {import('./demo-staff.mjs').DemoStaff} [staff] whoever signs in to the console
 * @property {Partial<import('@ameen/kernel').Tenant>} [changes]
 */

/**
 * Makes one demo tenant at the host `<tenant>.localhost`, or brings the sign-in of an existing one up to date.
 * @param {Modules} modules
 * @param {SeedOptions} options
 */
export async function seedDemoTenant(modules, { tenant: id, pack: packId, signIn, staff, origins = [], changes = {} }) {
  if (modules.config.environment === 'production') throw new Error('demo tenants are not made in production');
  const { identity, policy, store, web, packs } = modules;
  const pack = packs.find((loaded) => loaded.id === packId);
  if (!pack) throw new Error(`the pack ${packId} is not loaded`);
  const scope = tenantScope(id);
  const operator = demoStaff('platform:demo-operator', id, ['platform:owner']);
  const [admin, alice, bob] = [demoStaff('demo-admin', id, ['tenant_admin']), demoStaff('demo-alice', id, ['engineer', 'risk']), demoStaff('demo-bob', id, ['engineer', 'risk', 'tenant_admin'])];
  const known = await store.platform.tenants.get(platformScope(), scope.tenantId);
  if (!known) {
    const at = new Date().toISOString();
    await store.platform.tenants.put(platformScope(), { id: scope.tenantId, displayName: id, mode: 'demo', status: 'active', residency: { restrict: false, home: 'local', allowed: [] }, autonomyCeiling: 'L3', defaultLocale: pack.content.manifest.defaultLocale, locales: [...pack.content.manifest.locales], packIds: [packId], privacy: { anonymiseModelInput: true }, createdAt: at, updatedAt: at, ...changes });
    for (const person of [alice, bob]) await identity.roles.assign(scope, { subject: { kind: 'staff', id: person.id }, roles: person.roles, by: admin });
    const rules = /** @type {import('@ameen/policy').RuleSet | undefined} */ (/** @type {unknown} */ (pack.content.rules));
    if (rules) {
      await policy.ruleSets.store(scope, rules, alice);
      await policy.ruleSets.bootstrap(scope, rules.version, demoStaff(bob.id, id, ['risk']));
    }
    await identity.access.set(scope, { anonymousCustomers: true }, admin);
    await identity.hosts.bind(scope, `${id}.localhost`, operator);
  }
  await identity.issuers.put(scope, signIn.issuer(id), operator);
  if (staff) await identity.issuers.put(scope, staff.issuer(id), operator);
  await web.set(scope, { origins: [...origins], timeZone: 'Asia/Dubai', limits: {} }, admin);
  return { scope, alice, bob, admin };
}

/**
 * Connects a demo tenant to a system by its pack's first connection template, with the connector and every binding approved by two people.
 * @param {Modules} modules
 * @param {{ tenant: string, pack: string, location: string, people: { alice: Principal, bob: Principal } }} options
 */
export async function connectDemoTenant({ store, packs, policy, gateway }, { tenant: id, pack, location, people: { alice, bob } }) {
  const scope = tenantScope(id);
  const tenant = (await store.platform.tenants.get(platformScope(), scope.tenantId))?.tenant;
  const [connection] = packs.find((loaded) => loaded.id === pack)?.content.connections ?? [];
  if (!tenant || !connection) throw new Error(`${id} cannot be connected`);
  /** @param {string} kind @param {import('@ameen/kernel').JsonObject} payload */
  const approve = async (kind, payload) => {
    const change = await policy.approvals.submit(scope, { kind, payload, reason: 'connect', maker: alice });
    await policy.approvals.decide(scope, change.id, { checker: bob, approve: true });
    await policy.approvals.apply(scope, change.id, { by: alice });
  };
  await withTenant(tenant, async () => {
    /** @type {import('@ameen/kernel').ConnectorDef} */
    const connector = { id: connection.id, kind: connection.kind, displayName: connection.id, region: 'local', location, readOnly: false, enabled: true, settings: { operations: connection.operations } };
    await approve(CONNECTOR_KIND, (await gateway.connectors.propose(scope, connector, alice)).payload);
    for (const { actionId, operation, argumentMapping, resultMapping, resultMasking } of connection.bindings) {
      const binding = /** @type {import('@ameen/kernel').ActionBinding} */ (/** @type {unknown} */ ({ actionId, version: '1', source: 'tenant', target: { kind: 'connector', ref: connection.id, operation }, argumentMapping, resultMapping, approval: { state: 'pending' }, secrets: {}, ...(resultMasking ? { settings: { resultMasking } } : {}) }));
      await approve(BINDING_KIND, (await gateway.bindings.propose(scope, binding, alice)).payload);
    }
  });
}
