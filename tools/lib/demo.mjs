/**
 * Demo tenants for a server that is running: made through the platform's own interfaces, as an
 * operator would, with a sign-in anybody can use. For demonstrations, the end-to-end script and
 * tests. It refuses a server in production, and nothing under packages/ knows of it.
 */
import { cryptoRegistry, platformScope, tenantScope } from '@ameen/kernel';

/** @typedef {import('@ameen/server').Modules} Modules */
/** @typedef {import('@ameen/kernel').Principal} Principal */

/** The pack of each demo tenant. The clinic runs on the general pack until it has one of its own. */
export const DEMO_TENANTS = Object.freeze({ 'demo-bank': 'bank', 'demo-hotel': 'hospitality', 'demo-shop': 'generic', 'demo-clinic': 'generic' });

const AUDIENCE = 'ameen-demo';
/** @param {string} tenant */
const issuerOf = (tenant) => `https://sign-in.${tenant}.example`;
/** @param {string} text */
const encoded = (text) => Buffer.from(text).toString('base64url');

/** Signs customers of the demo tenants in: an issuer with a key of its own. */
export function createDemoSignIn() {
  const kid = 'demo-sign-in';
  const pair = cryptoRegistry.generateSigningKeyPair('ed25519', { kid });
  // An Ed25519 public key in SPKI form is 12 bytes of header and the 32 bytes of the key.
  const x = Buffer.from(cryptoRegistry.exportPublicKey(pair.publicKey).spki, 'base64url').subarray(12).toString('base64url');
  return Object.freeze({
    /** @param {string} tenant */
    issuer: (tenant) => ({ issuer: issuerOf(tenant), audiences: [AUDIENCE], algorithms: ['EdDSA'], jwks: { keys: [{ kty: 'OKP', crv: 'Ed25519', x, kid }] }, subjectKind: 'customer' }),
    /**
     * A token of an hour for one customer.
     * @param {string} tenant
     * @param {string} customer
     * @param {Record<string, unknown>} [claims]
     */
    token(tenant, customer, claims = {}) {
      const now = Math.floor(Date.now() / 1000);
      const input = `${encoded(JSON.stringify({ alg: 'EdDSA', typ: 'JWT', kid }))}.${encoded(JSON.stringify({ iss: issuerOf(tenant), aud: AUDIENCE, sub: customer, iat: now, exp: now + 3600, ...claims }))}`;
      return `${input}.${cryptoRegistry.sign(pair.privateKey, input).value}`;
    },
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
 * @property {Partial<import('@ameen/kernel').Tenant>} [changes]
 */

/**
 * Makes one demo tenant at the host `<tenant>.localhost`, or brings the sign-in of an existing one up to date.
 * @param {Modules} modules
 * @param {SeedOptions} options
 */
export async function seedDemoTenant(modules, { tenant: id, pack: packId, signIn, origins = [], changes = {} }) {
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
    await store.platform.tenants.put(platformScope(), { id: scope.tenantId, displayName: id, mode: 'demo', status: 'active', residency: { restrict: false, home: 'local', allowed: [] }, autonomyCeiling: 'L3', defaultLocale: 'en', locales: ['en', 'ar'], packIds: [packId], privacy: { anonymiseModelInput: true }, createdAt: at, updatedAt: at, ...changes });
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
  await web.set(scope, { origins: [...origins], timeZone: 'Asia/Dubai', limits: {} }, admin);
  return { scope, alice, bob, admin };
}
