/**
 * Who reaches which endpoint of the admin API, written down by hand and not taken from the code:
 * a permission that is changed in the table of the routes, or in the definition of a role, has to
 * be changed here too, by somebody who means it.
 *
 * One letter for each role. A tenant's: A admin, E engineer, B business, O operations, R risk,
 * P privacy, S security, U auditor. The platform's: W owner, O operator, U auditor.
 */
export const LETTERS = {
  tenant: { tenant_admin: 'A', engineer: 'E', business: 'B', operations: 'O', risk: 'R', privacy: 'P', security: 'S', auditor: 'U' },
  platform: { 'platform:owner': 'W', 'platform:operator': 'O', 'platform:auditor': 'U' },
} as const;

const EVERYONE = 'AEBORPSU';

export interface ChangeAccess {
  readonly propose: string;
  readonly approve: string;
  readonly apply: string;
  /** Who sees what it is about: exactly those who can read the thing itself. */
  readonly see: string;
}
const CONFIGURED: ChangeAccess = { propose: 'AEB', approve: 'ARS', apply: 'AEB', see: EVERYONE };
const PRIVACY: ChangeAccess = { propose: 'AP', approve: 'ARS', apply: 'AP', see: EVERYONE };
const OWNERS: ChangeAccess = { propose: 'W', approve: 'W', apply: 'W', see: 'W' };

/** Every kind of change that needs a second person, by the level it is asked for at. */
export const CHANGES: Readonly<Record<'tenant' | 'platform', Readonly<Record<string, ChangeAccess>>>> = {
  tenant: {
    'action.connector.activate': CONFIGURED,
    'action.binding.activate': CONFIGURED,
    'pack.overlay.activate': CONFIGURED,
    'config.bundle.import': CONFIGURED,
    'knowledge.source.use': CONFIGURED,
    'knowledge.answer.use': CONFIGURED,
    // One change of the connection, the rules, the actions and how the assistant presents itself: for whoever may do each of them alone.
    // E and B are told that it is not approved yet. Of one that is, they are refused what they may not do themselves: connect-people.test.ts.
    'connect.publish': { propose: 'A', approve: 'AR', apply: 'AEB', see: EVERYONE },
    'policy.rule_set.activate': { propose: 'AR', approve: 'AR', apply: 'AR', see: 'AERU' },
    'consent.version.activate': PRIVACY,
    'retention.schedule.set': PRIVACY,
    'model.settings.loosen': { propose: 'AE', approve: 'ARS', apply: 'AE', see: EVERYONE },
    'security.export.set': { propose: 'AS', approve: 'ARS', apply: 'AS', see: 'ARPSU' },
    // All personal data of the tenant's customers are in it: the second person is the one who answers for them.
    'tenant.archive': { propose: 'A', approve: 'AP', apply: 'A', see: 'ARPSU' },
    'identity.issuer.change': { propose: 'AS', approve: 'AS', apply: 'AS', see: 'AESU' },
    'identity.host.change': { propose: 'A', approve: 'AS', apply: 'A', see: 'AESU' },
    // Only the operator gives a name without a proof, and does it at the platform's own host.
    'identity.host.assign': { propose: '', approve: '', apply: '', see: 'AESU' },
  },
  platform: {
    'platform.tenant.identity': OWNERS,
    'platform.tenant.restore': OWNERS,
    'platform.tenant.erase': { ...OWNERS, see: 'WOU' },
    'platform.ledger.recover': { ...OWNERS, see: 'WU' },
    'platform.model.advance': { ...OWNERS, see: 'WOU' },
  },
};

/** Who sees the content of each part of a bundle. */
export const PARTS: Readonly<Record<string, string>> = {
  hosts: 'AESU', issuers: 'AESU', exchanges: 'AESU', agents: 'AESU', roles: 'ASU', policies: 'AERU',
  connectors: EVERYONE, bindings: EVERYONE, overlays: EVERYONE, consent: EVERYONE, retention: EVERYONE, models: EVERYONE, channel: EVERYONE, knowledge: EVERYONE,
};

/** Endpoint, who reaches it, and, where the answer can hold personal data, who of them sees it unmasked. */
export const ACCESS: Readonly<Record<string, readonly [reach: string, clear?: string]>> = {
  'GET /me': [EVERYONE],
  'GET /tenant': [EVERYONE],
  'PUT /tenant/web': ['A'],
  'PUT /tenant/access': ['A'],
  'GET /switches': [EVERYONE],
  'PUT /switches': ['AOS'],
  'GET /keys': ['AESU'],
  'POST /keys': ['AS'],
  'POST /keys/:id/rotate': ['AS'],
  'POST /keys/:id/revoke': ['AS'],
  'GET /issuers': ['AESU'],
  'POST /issuers/changes': ['AS'],
  'GET /hosts': ['AESU'],
  'POST /hosts/challenge': ['A'],
  'POST /hosts/changes': ['A'],
  'GET /exchanges': ['AESU'],
  'PUT /exchanges': ['AS'],
  'POST /exchanges/remove': ['AS'],
  'GET /roles': ['ASU'],
  'PUT /roles': ['AS'],
  'GET /agents': ['AESU'],
  'PUT /agents': ['AE'],
  'GET /packs': [EVERYONE],
  'GET /overlays/proposals': [EVERYONE],
  'POST /overlays/changes': ['AEB'],
  'GET /actions': [EVERYONE],
  'GET /bindings': [EVERYONE],
  'POST /bindings/changes': ['AEB'],
  'POST /bindings/revoke': ['AEB'],
  'GET /connectors': [EVERYONE],
  'POST /connectors/changes': ['AEB'],
  'POST /connectors/revoke': ['AEB'],
  'GET /connect/drafts': [EVERYONE],
  'POST /connect/drafts': ['AEB'],
  'GET /connect/drafts/:id': [EVERYONE],
  'PUT /connect/drafts/:id': ['AEB'],
  'POST /connect/drafts/:id/remove': ['AEB'],
  'POST /connect/drafts/:id/source': ['AEB'],
  'POST /connect/drafts/:id/connection': ['AEB'],
  'POST /connect/drafts/:id/preview': ['AEB', 'A'],
  'POST /connect/drafts/:id/sandbox': ['AEB'],
  'POST /connect/drafts/:id/changes': ['AEB'],
  // The staff of a tenant see all of its knowledge, whatever labels a customer needs for it.
  'GET /knowledge/sources': [EVERYONE],
  'POST /knowledge/sources': ['AEB'],
  'GET /knowledge/sources/:id': [EVERYONE],
  'GET /knowledge/sources/:id/text': [EVERYONE],
  'GET /knowledge/sources/:id/page': [EVERYONE],
  'GET /knowledge/sources/:id/original': ['AEBRS'],
  'POST /knowledge/sources/:id/figures': ['AEB'],
  'POST /knowledge/sources/:id/changes': ['AEB'],
  'POST /knowledge/sources/:id/refresh': ['AEB'],
  'POST /knowledge/sources/:id/withdraw': ['AEB'],
  'POST /knowledge/search': [EVERYONE],
  'GET /knowledge/answers': [EVERYONE],
  'POST /knowledge/answers/changes': ['AEB'],
  'POST /knowledge/answers/:id/withdraw': ['AEB'],
  'GET /policies': ['AERU'],
  'GET /policy-start': ['AERU'],
  'GET /policies/:version': ['AERU'],
  'POST /policies': ['AR'],
  'POST /policies/check': ['AR'],
  'POST /policies/effect': ['AR'],
  'POST /policies/:version/changes': ['AR'],
  'POST /policies/:version/first': ['AR'],
  'GET /models': [EVERYONE],
  'PUT /models': ['AE'],
  'GET /models/evidence': ['ARPSU'],
  'GET /usage': ['AEBU'],
  'GET /costs': ['AEBU'],
  'GET /quality': ['ABORPU'],
  'GET /quality/evaluations': ['ABORPSU'],
  'GET /changes': [EVERYONE],
  'GET /changes/:id': [EVERYONE],
  'POST /changes/:id/effect': ['AR'],
  'POST /changes/:id/decision': ['ARPS'],
  'POST /changes/:id/apply': ['AEBRPS'],
  'GET /break-glass': ['ARPSU'],
  'POST /break-glass': ['AS'],
  'POST /break-glass/:id/use': ['AS'],
  'POST /break-glass/:id/close': ['AS'],
  'POST /break-glass/:id/review': ['AR'],
  'POST /conversations/search': ['ABORPU', 'AO'],
  'GET /held-actions': ['AORPSU', 'AOR'],
  'POST /held-actions/:id': ['AOR', 'AOR'],
  'GET /unfinished-actions': ['AORPSU', 'AO'],
  'POST /unfinished-actions/:id': ['AO'],
  'GET /consent': [EVERYONE],
  'POST /consent/versions': ['AP'],
  'POST /consent/changes': ['AP'],
  'POST /consent/lookup': ['AP', 'AP'],
  'GET /data-requests': ['ARPSU', 'AP'],
  'POST /data-requests': ['AP', 'AP'],
  'POST /data-requests/:id/assign': ['AP', 'AP'],
  'POST /data-requests/:id/note': ['AP', 'AP'],
  'POST /data-requests/:id/fulfil': ['AP', 'AP'],
  'POST /data-requests/:id/reject': ['AP', 'AP'],
  'GET /security-export': ['ARPSU'],
  'POST /security-export/changes': ['AS'],
  'POST /security-export/off': ['AS'],
  'GET /retention': [EVERYONE],
  'POST /retention/changes': ['AP'],
  'GET /audit': ['ARPSU', 'AP'],
  'GET /receipts': ['ARPSU', 'AP'],
  'POST /audit/verify': ['ARPSU'],
  'POST /archive/changes': ['A'],
  'POST /archive': ['A'],
  'GET /evidence/frameworks': ['ARPSU'],
  'GET /evidence/frameworks/:id': ['ARPSU'],
  'GET /evidence/packs': ['ARPSU'],
  'POST /evidence/packs': ['ARU'],
  'POST /bundle/export': ['A'],
  'POST /bundle': ['AEB'],
  'POST /bundle/compare': ['AEBRS'],
  'POST /bundle/changes': ['AEB'],
  'GET /bundle/history': [EVERYONE],
  'POST /bundle/rollback': ['AEB'],

  'GET /platform/me': ['WOU'],
  'GET /platform/models/evidence': ['WU'],
  'GET /platform/tenants': ['WOU'],
  'GET /platform/tenants/:id': ['WOU'],
  'PUT /platform/tenants/:id': ['W'],
  'GET /platform/tenants/:id/ledger': ['WU'],
  'POST /platform/tenants/:id/identity': ['W'],
  'POST /platform/tenants/:id/export': ['W'],
  'POST /platform/tenants/:id/erase': ['W'],
  'POST /platform/tenants/:id/restore': ['W'],
  'POST /platform/tenants/:id/ledger/recovery': ['W'],
  'GET /platform/releases': ['WOU'],
  'GET /platform/switches': ['WOU'],
  'PUT /platform/switches': ['W'],
  'GET /platform/models': ['WOU'],
  'GET /platform/models/reports/:id': ['WOU'],
  'POST /platform/models': ['W'],
  'POST /platform/models/:id/check': ['W'],
  'POST /platform/models/:id/advance': ['W'],
  'POST /platform/models/:id/take-back': ['W'],
  'GET /platform/audit': ['WU'],
  'POST /platform/audit/verify': ['WU'],
  'GET /platform/changes': ['WOU'],
  'GET /platform/changes/:id': ['WOU'],
  'POST /platform/changes/:id/decision': ['W'],
  'POST /platform/changes/:id/apply': ['W'],
};
