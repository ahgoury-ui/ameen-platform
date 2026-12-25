/** What the operator's people see and do, at the platform's own host. */
import { BY_BEFORE, BY_CURSOR, REASON, col, get, type Action, type Json, type Row, type Screen } from '../definition.js';
import { RECORDED, changeList } from './changes.js';
import { switchAction } from './watch.js';

const RECORD = '{\n  "displayName": "",\n  "mode": "demo",\n  "status": "provisioning",\n  "residency": { "restrict": false, "home": "local", "allowed": [] },\n  "autonomyCeiling": "L3",\n  "defaultLocale": "en",\n  "locales": ["en", "ar"],\n  "packIds": ["generic"],\n  "privacy": { "anonymiseModelInput": true }\n}';
const first = get('/platform/tenants/:id');
/** What two people decide on when a ledger is to go on. The request names the digest of exactly this. */
const DAMAGE = [col('l.findings', 'first.damage.verification.findings', 'code'), col('l.refused', 'first.damage.refused'), col('l.lostThrough', 'first.damage.lostThrough'), col('l.beyondRecovery', 'first.damage.beyondRecovery'), col('l.digest', 'first.damage.state', 'code')];
/** The record that goes, in the version the request names. */
const ERASED = [col('l.record', 'first.tenant', 'code'), col('l.version', 'first.version')];
/** The record without what the platform sets itself. */
const editable = (tenant: Json | undefined): Json => {
  const { id: _id, createdAt: _createdAt, updatedAt: _updatedAt, ...rest } = (tenant ?? {}) as Row;
  return rest;
};
const identityChange = (id: string, title: Action['title'], change: string, fields: NonNullable<Action['fields']>): Action => ({ id, method: 'POST', path: '/platform/tenants/:id/identity', title, hint: 'h.tenantIdentity', fixed: { change }, fields: [...fields, REASON] });

const tenantActions: readonly Action[] = [
  { id: 'edit', method: 'PUT', path: '/platform/tenants/:id', title: 'a.editTenant', hint: 'h.editTenant', first, fixed: { version: '$first.version' }, fields: [{ name: 'tenant', label: 'l.record', kind: 'json', from: 'first.tenant' }], body: ({ tenant, version }) => ({ tenant: editable(tenant), version: version ?? 0 }) },
  { id: 'ledger', method: 'GET', path: '/platform/tenants/:id/ledger', title: 'a.checkLedger', answer: 'show' },
  identityChange('assign-host', 'a.assignHost', 'assign-host', [{ name: 'host', label: 'l.host', kind: 'text' }]),
  identityChange('release-host', 'a.releaseHost', 'release-host', [{ name: 'host', label: 'l.host', kind: 'text' }]),
  identityChange('set-issuer', 'a.setIssuer', 'set-issuer', [{ name: 'config', label: 'l.issuerSettings', kind: 'json' }]),
  identityChange('remove-issuer', 'a.removeIssuer', 'remove-issuer', [{ name: 'issuer', label: 'l.issuer', kind: 'text' }]),
  { id: 'export', method: 'POST', path: '/platform/tenants/:id/export', title: 'a.export', hint: 'h.export', answer: 'file' },
  { id: 'recover', method: 'POST', path: '/platform/tenants/:id/ledger/recovery', title: 'a.recoverLedger', hint: 'h.recoverLedger', grave: true, first: get('/platform/tenants/:id/ledger'), shows: DAMAGE, fixed: { state: '$first.damage.state' }, fields: [REASON] },
  { id: 'erase', method: 'POST', path: '/platform/tenants/:id/erase', title: 'a.eraseTenant', hint: 'h.eraseTenant', grave: true, first, shows: ERASED, when: ({ status }) => status === 'suspended' || status === 'deleted', fixed: { version: '$first.version' }, fields: [REASON] },
];

export const platformScreens: readonly Screen[] = [
  {
    id: 'deployment', level: 'platform', group: 'platform', title: 's.overview', intro: 'i.deployment',
    blocks: [
      { kind: 'facts', id: 'switch', title: 's.platformSwitch', hint: 'h.platformSwitch', read: get('/platform/switches'), facts: [col('l.mode', 'mode', 'state')], actions: [switchAction('/platform/switches')] },
      changeList('/platform', { id: 'waiting', title: 's.waiting', fixed: { status: 'pending' }, filters: [] }),
    ],
  },
  {
    id: 'tenants', level: 'platform', group: 'platform', title: 's.tenants', intro: 'i.tenants',
    blocks: [{
      kind: 'list', id: 'tenants', title: 's.tenants', read: get('/platform/tenants'), next: BY_CURSOR,
      columns: [col('l.name', 'displayName'), col('l.id', 'id', 'code'), col('l.status', 'status', 'state'), col('l.mode', 'mode', 'state'), col('l.packs', 'packIds', 'list'), col('l.languages', 'locales', 'list'), col('l.residency', 'residency.home', 'code'), col('l.since', 'updatedAt', 'time')],
      actions: [
        { id: 'create', method: 'PUT', path: '/platform/tenants/:id', title: 'a.createTenant', hint: 'h.createTenant', fixed: { version: 0 }, fields: [{ name: 'id', label: 'l.id', kind: 'text' }, { name: 'tenant', label: 'l.record', kind: 'json', start: RECORD }] },
        { id: 'restore', method: 'POST', path: '/platform/tenants/:id/restore', title: 'a.restoreTenant', hint: 'h.restoreTenant', fields: [{ name: 'id', label: 'l.id', kind: 'text' }, { name: 'bundle', label: 'l.bundleFile', kind: 'file' }, REASON] },
      ],
      rowActions: tenantActions,
    }],
  },
  {
    id: 'releases', level: 'platform', group: 'platform', title: 's.releases', intro: 'i.releases',
    blocks: [
      { kind: 'list', id: 'packs', title: 's.loadedPacks', read: get('/platform/releases'), items: 'packs', columns: [col('l.pack', 'id', 'code'), col('l.version', 'version', 'code'), col('l.digest', 'digest', 'code')] },
      { kind: 'list', id: 'fit', title: 's.fit', hint: 'h.fit', read: get('/platform/releases'), next: BY_CURSOR, columns: [col('l.tenant', 'tenantId', 'code'), col('l.status', 'status', 'state'), col('l.packs', 'packIds', 'list'), col('l.fits', 'versions', 'code'), col('l.problem', 'problem')] },
    ],
  },
  { id: 'platform-approvals', level: 'platform', group: 'platform', title: 's.approvals', intro: 'i.approvals', blocks: [changeList('/platform')] },
  {
    id: 'platform-audit', level: 'platform', group: 'platform', title: 's.audit', intro: 'i.platformAudit',
    blocks: [{
      kind: 'list', id: 'records', title: 's.records', read: get('/platform/audit'), next: BY_BEFORE, columns: [...RECORDED, col('l.content', 'body.data', 'code')],
      actions: [{ id: 'verify', method: 'POST', path: '/platform/audit/verify', title: 'a.verify', hint: 'h.verify', answer: 'show' }],
    }],
  },
];
