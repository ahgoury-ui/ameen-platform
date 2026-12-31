/**
 * Made-up staff for the console of the demo tenants and of the platform, one for each role and two
 * where a change needs two people, with a token issuer that signs in whoever is chosen. Anybody can
 * be anyone here: for demonstrations and tests only. See tools/serve.mjs, which refuses production.
 */
import { createDemoKey } from './demo.mjs';

export const CONSOLE_HOST = 'platform.localhost';
/** The id under which the platform keeps its own data, which a sign-in at its host is for. */
export const PLATFORM = 'ameen-platform';
export const CLIENT = 'ameen-console-demo';

/** @typedef {{ readonly id: string, readonly role: string, readonly does: string }} Person */
/** @type {readonly Person[]} */
export const TENANT_STAFF = Object.freeze([
  { id: 'demo-admin', role: 'tenant_admin', does: 'runs the tenant' },
  { id: 'demo-admin-2', role: 'tenant_admin', does: 'the second person of the first' },
  { id: 'demo-engineer', role: 'engineer', does: 'connects systems and proposes changes' },
  { id: 'demo-business', role: 'business', does: 'adapts what the assistant offers' },
  { id: 'demo-operations', role: 'operations', does: 'looks after conversations and held actions' },
  { id: 'demo-desk', role: 'desk', does: 'answers customers who asked for a person' },
  { id: 'demo-desk-2', role: 'desk', does: 'a colleague at the same desk' },
  { id: 'demo-risk', role: 'risk', does: 'writes rules and approves changes' },
  { id: 'demo-privacy', role: 'privacy', does: 'consent, data requests and retention' },
  { id: 'demo-security', role: 'security', does: 'keys, sign-in and roles' },
  { id: 'demo-auditor', role: 'auditor', does: 'reads everything and changes nothing' },
]);
/** @type {readonly Person[]} */
export const PLATFORM_STAFF = Object.freeze([
  { id: 'demo-owner', role: 'platform:owner', does: 'runs the deployment' },
  { id: 'demo-owner-2', role: 'platform:owner', does: 'the second person of the first' },
  { id: 'demo-operator', role: 'platform:operator', does: 'sees tenants and their use' },
  { id: 'demo-platform-auditor', role: 'platform:auditor', does: 'reads the ledgers' },
]);

/** @typedef {ReturnType<typeof createDemoStaff>} DemoStaff */

/** @param {string} site address of the demo site, which has the page where one chooses who to be */
export function createDemoStaff(site) {
  const key = createDemoKey('demo-staff');
  /** @param {string} tenant */
  const nameOf = (tenant) => `https://staff.${tenant}.example`;
  /** @param {string} page where one chooses who to be */
  const signIn = (page) => ({ clientId: CLIENT, authorizationEndpoint: `${site}${page}`, tokenEndpoint: `${site}/staff/token` });
  /** @param {readonly Person[]} people */
  const roleMap = (people) => Object.fromEntries(people.map(({ role }) => [role, role]));
  const common = { audiences: [CLIENT], algorithms: ['EdDSA'], jwks: key.jwks, subjectKind: 'staff', roleClaim: 'roles' };
  return Object.freeze({
    /** The issuer of one tenant's staff. @param {string} tenant */
    issuer: (tenant) => ({ issuer: nameOf(tenant), ...common, roleMap: roleMap(TENANT_STAFF), signIn: signIn('/staff') }),
    /** The issuer of the operator's staff, for the operator's settings. */
    platformIssuer: () => ({ issuer: nameOf(PLATFORM), ...common, roleMap: roleMap(PLATFORM_STAFF), tenantClaim: 'tenant', signIn: signIn('/staff/operator') }),
    /**
     * @param {string} tenant or the platform, by its reserved id
     * @param {string} id
     * @param {Record<string, unknown>} [claims]
     */
    token(tenant, id, claims = {}) {
      const people = tenant === PLATFORM ? PLATFORM_STAFF : TENANT_STAFF;
      const person = people.find((one) => one.id === id);
      return key.token({ iss: nameOf(tenant), aud: CLIENT, sub: id, roles: person ? [person.role] : [], ...(tenant === PLATFORM ? { tenant: PLATFORM } : {}), ...claims });
    },
    /** A token of the operator's staff for work inside one tenant. @param {string} tenant @param {string} id @param {Record<string, unknown>} [claims] */
    tokenInside: (tenant, id, claims = {}) => key.token({ iss: nameOf(PLATFORM), aud: CLIENT, sub: id, roles: PLATFORM_STAFF.filter((one) => one.id === id).map(({ role }) => role), tenant, ...claims }),
  });
}
