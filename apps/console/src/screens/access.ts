/** Who may reach the platform on behalf of a tenant, and what the tenant is. */
import { BY_CURSOR, REASON, col, get, type Field, type Row, type Screen } from '../definition.js';

const ISSUER = '{\n  "issuer": "https://sign-in.example",\n  "audiences": ["console"],\n  "algorithms": ["ES256"],\n  "jwksUri": "https://sign-in.example/keys",\n  "subjectKind": "staff",\n  "roleClaim": "roles",\n  "roleMap": {}\n}';
/** Set for whoever is disabled now, so that a form nobody changed lets nobody back in. */
const SHUT_OUT: Field = { name: 'disabled', label: 'l.disabled', kind: 'flag', from: 'status', is: 'disabled' };
const usable = ({ status }: Row): boolean => status === 'active';

export const accessScreens: readonly Screen[] = [
  {
    id: 'tenant', level: 'tenant', group: 'access', title: 's.tenant', intro: 'i.tenant',
    blocks: [
      {
        kind: 'facts', id: 'tenant', title: 's.tenantRecord', hint: 'h.tenantRecord', read: get('/tenant'),
        facts: [col('l.name', 'tenant.displayName'), col('l.id', 'tenant.id', 'code'), col('l.status', 'tenant.status', 'state'), col('l.mode', 'tenant.mode', 'state'), col('l.languages', 'tenant.locales', 'list'), col('l.packs', 'tenant.packIds', 'list'), col('l.residency', 'tenant.residency', 'code'), col('l.autonomy', 'tenant.autonomyCeiling', 'code')],
      },
      {
        kind: 'facts', id: 'channel', title: 's.channel', read: get('/tenant'),
        facts: [col('l.sites', 'web.origins', 'list'), col('l.timeZone', 'web.timeZone'), col('l.limits', 'web.limits', 'code'), col('l.anonymous', 'access.anonymousCustomers', 'flag')],
        actions: [
          {
            id: 'web', method: 'PUT', path: '/tenant/web', title: 'a.setChannel', hint: 'h.setChannel',
            fields: [{ name: 'origins', label: 'l.sites', kind: 'lines', hint: 'h.sites', from: 'web.origins', optional: true }, { name: 'timeZone', label: 'l.timeZone', kind: 'text', from: 'web.timeZone', optional: true }, { name: 'limits', label: 'l.limits', kind: 'json', hint: 'h.channelLimits', from: 'web.limits', start: '{}' }, { name: 'brandName', label: 'c.brandName', kind: 'text', hint: 'c.brandHint', from: 'web.brand.name', optional: true }, { name: 'brandColor', label: 'c.brandColor', kind: 'text', from: 'web.brand.color', optional: true }],
            fixed: { version: '$versions.web' },
            body: ({ origins, timeZone, limits, version, brandName, brandColor }) => ({ version: version ?? 0, settings: { origins: origins ?? [], limits: limits ?? {}, ...(timeZone === undefined ? {} : { timeZone }), ...(brandName === undefined && brandColor === undefined ? {} : { brand: { name: brandName ?? '', ...(brandColor === undefined ? {} : { color: brandColor }) } }) } }),
          },
          { id: 'access', method: 'PUT', path: '/tenant/access', title: 'a.setAccess', hint: 'h.setAccess', fixed: { version: '$versions.access' }, fields: [{ name: 'anonymousCustomers', label: 'l.anonymous', kind: 'flag', from: 'access.anonymousCustomers' }] },
        ],
      },
    ],
  },
  {
    id: 'keys', level: 'tenant', group: 'access', title: 's.keys', intro: 'i.keys',
    blocks: [{
      kind: 'list', id: 'keys', title: 's.keys', read: get('/keys'), next: BY_CURSOR,
      columns: [col('l.name', 'name'), col('l.id', 'id', 'code'), col('l.status', 'status', 'state'), col('l.roles', 'roles', 'list'), col('l.scopes', 'scopes', 'list'), col('l.answersFor', 'responsible.id'), col('l.time', 'createdAt', 'time'), col('l.until', 'expiresAt', 'time'), col('l.lastUsed', 'lastUsedAt', 'time')],
      actions: [{ id: 'issue', method: 'POST', path: '/keys', title: 'a.issueKey', hint: 'h.issueKey', answer: 'secret', fields: [{ name: 'name', label: 'l.name', kind: 'text' }, { name: 'roles', label: 'l.roles', kind: 'lines', start: 'service', optional: true }, { name: 'scopes', label: 'l.scopes', kind: 'lines', hint: 'h.scopes', optional: true }, { name: 'expiresInDays', label: 'l.days', kind: 'number', optional: true }] }],
      rowActions: [
        { id: 'rotate', method: 'POST', path: '/keys/:id/rotate', title: 'a.rotateKey', hint: 'h.rotateKey', answer: 'secret', when: usable, fields: [{ name: 'overlapHours', label: 'l.overlapHours', kind: 'number', optional: true }, { name: 'expiresInDays', label: 'l.days', kind: 'number', optional: true }] },
        { id: 'revoke', method: 'POST', path: '/keys/:id/revoke', title: 'a.revoke', hint: 'h.revokeKey', grave: true, when: usable },
      ],
    }],
  },
  {
    id: 'sign-in', level: 'tenant', group: 'access', title: 's.signIn', intro: 'i.signIn',
    blocks: [
      {
        kind: 'list', id: 'issuers', title: 's.issuers', read: get('/issuers'),
        columns: [col('l.issuer', 'issuer', 'code'), col('l.for', 'subjectKind', 'state'), col('l.audiences', 'audiences', 'list'), col('l.algorithms', 'algorithms', 'list'), col('l.roleMap', 'roleMap', 'code')],
        actions: [{ id: 'set', method: 'POST', path: '/issuers/changes', title: 'a.setIssuer', hint: 'h.setIssuer', fields: [{ name: 'config', label: 'l.issuerSettings', kind: 'json', start: ISSUER }, REASON] }],
        rowActions: [
          { id: 'change', method: 'POST', path: '/issuers/changes', title: 'a.change', hint: 'h.setIssuer', fields: [{ name: 'config', label: 'l.issuerSettings', kind: 'json', from: 'row' }, REASON] },
          { id: 'remove', method: 'POST', path: '/issuers/changes', title: 'a.remove', hint: 'h.secondPerson', grave: true, fixed: { remove: '$issuer' }, fields: [REASON] },
        ],
      },
      {
        kind: 'list', id: 'hosts', title: 's.hosts', hint: 'h.hosts', read: get('/hosts'), columns: [col('l.host', 'value', 'code')],
        actions: [
          { id: 'challenge', method: 'POST', path: '/hosts/challenge', title: 'a.hostChallenge', hint: 'h.hostChallenge', answer: 'show', fields: [{ name: 'host', label: 'l.host', kind: 'text' }] },
          { id: 'bind', method: 'POST', path: '/hosts/changes', title: 'a.bindHost', hint: 'h.bindHost', fixed: { action: 'bind' }, fields: [{ name: 'host', label: 'l.host', kind: 'text' }, REASON] },
        ],
        rowActions: [{ id: 'unbind', method: 'POST', path: '/hosts/changes', title: 'a.remove', hint: 'h.secondPerson', grave: true, fixed: { action: 'unbind', host: '$value' }, fields: [REASON] }],
      },
      {
        kind: 'list', id: 'exchanges', title: 's.exchanges', hint: 'h.exchanges', read: get('/exchanges'),
        columns: [col('l.system', 'audience', 'code'), col('l.exchanger', 'exchanger', 'code'), col('l.settings', 'settings', 'code'), col('l.setBy', 'updatedBy.id'), col('l.since', 'updatedAt', 'time')],
        actions: [{ id: 'set', method: 'PUT', path: '/exchanges', title: 'a.setExchange', fixed: { version: 0 }, fields: [{ name: 'audience', label: 'l.system', kind: 'text' }, { name: 'exchanger', label: 'l.exchanger', kind: 'text', start: 'token-service' }, { name: 'settings', label: 'l.settings', kind: 'json', start: '{ "service": "main" }' }] }],
        rowActions: [
          { id: 'change', method: 'PUT', path: '/exchanges', title: 'a.change', fixed: { audience: '$audience', version: '$version' }, fields: [{ name: 'exchanger', label: 'l.exchanger', kind: 'text', from: 'exchanger' }, { name: 'settings', label: 'l.settings', kind: 'json', from: 'settings' }] },
          { id: 'remove', method: 'POST', path: '/exchanges/remove', title: 'a.remove', grave: true, fixed: { audience: '$audience' } },
        ],
      },
    ],
  },
  {
    id: 'roles', level: 'tenant', group: 'access', title: 's.roles', intro: 'i.roles',
    blocks: [
      {
        kind: 'list', id: 'people', title: 's.assignments', hint: 'h.assignments', read: get('/roles'), next: BY_CURSOR,
        columns: [col('l.who', 'subject.id'), col('l.kind', 'subject.kind', 'state'), col('l.roles', 'roles', 'list'), col('l.status', 'status', 'state'), col('l.setBy', 'updatedBy.id'), col('l.since', 'updatedAt', 'time')],
        actions: [{ id: 'assign', method: 'PUT', path: '/roles', title: 'a.assignRoles', hint: 'h.assignRoles', fixed: { version: 0 }, fields: [{ name: 'kind', label: 'l.kind', kind: 'choice', choices: ['staff', 'service'] }, { name: 'subject', label: 'l.who', kind: 'text' }, { name: 'roles', label: 'l.roles', kind: 'lines', optional: true }, { name: 'disabled', label: 'l.disabled', kind: 'flag' }] }],
        rowActions: [{ id: 'change', method: 'PUT', path: '/roles', title: 'a.change', hint: 'h.assignRoles', fixed: { kind: '$subject.kind', subject: '$subject.id', version: '$version' }, fields: [{ name: 'roles', label: 'l.roles', kind: 'lines', from: 'roles', optional: true }, SHUT_OUT] }],
      },
      { kind: 'list', id: 'catalogue', title: 's.catalogue', read: get('/roles'), items: 'catalogue', columns: [col('l.role', 'name', 'code'), col('l.permissions', 'permissions', 'list')] },
    ],
  },
  {
    id: 'agents', level: 'tenant', group: 'access', title: 's.agents', intro: 'i.agents',
    blocks: [{
      kind: 'list', id: 'agents', title: 's.agents', read: get('/agents'), next: BY_CURSOR,
      columns: [col('l.name', 'displayName'), col('l.id', 'id', 'code'), col('l.scopes', 'scopes', 'list'), col('l.status', 'status', 'state'), col('l.setBy', 'updatedBy.id'), col('l.since', 'updatedAt', 'time')],
      actions: [{ id: 'register', method: 'PUT', path: '/agents', title: 'a.registerAgent', fixed: { version: 0 }, fields: [{ name: 'id', label: 'l.id', kind: 'text' }, { name: 'displayName', label: 'l.name', kind: 'text' }, { name: 'scopes', label: 'l.scopes', kind: 'lines', hint: 'h.scopes', optional: true }, { name: 'disabled', label: 'l.disabled', kind: 'flag' }] }],
      rowActions: [{ id: 'change', method: 'PUT', path: '/agents', title: 'a.change', fixed: { id: '$id', version: '$version' }, fields: [{ name: 'displayName', label: 'l.name', kind: 'text', from: 'displayName' }, { name: 'scopes', label: 'l.scopes', kind: 'lines', hint: 'h.scopes', from: 'scopes', optional: true }, SHUT_OUT] }],
    }],
  },
  {
    id: 'security-export', level: 'tenant', group: 'access', title: 's.securityExport', intro: 'i.securityExport',
    blocks: [{
      kind: 'facts', id: 'export', title: 's.exportDelivery', hint: 'h.exportDelivery', read: get('/security-export'),
      facts: [col('l.status', 'delivery.status', 'state'), col('l.sendTo', 'settings.url', 'code'), col('l.credentialRef', 'settings.credentialRef', 'code'), col('l.authScheme', 'settings.scheme', 'code'), col('l.deliveredAt', 'delivery.deliveredAt', 'time'), col('l.deliveredThrough', 'delivery.through', 'count'), col('l.failingSince', 'delivery.failingSince', 'time'), col('l.exportFailure', 'delivery.failure', 'code'), col('l.nextTry', 'delivery.nextAt', 'time')],
      actions: [
        {
          id: 'set', method: 'POST', path: '/security-export/changes', title: 'a.setExport', hint: 'h.setExport', fixed: { version: '$version' },
          fields: [{ name: 'url', label: 'l.sendTo', kind: 'text', hint: 'h.sendTo', from: 'settings.url' }, { name: 'credentialRef', label: 'l.credentialRef', kind: 'text', hint: 'h.exportSecret', from: 'settings.credentialRef' }, { name: 'scheme', label: 'l.authScheme', kind: 'text', hint: 'h.authScheme', from: 'settings.scheme', start: 'Bearer', optional: true }, REASON],
        },
        { id: 'off', method: 'POST', path: '/security-export/off', title: 'a.exportOff', hint: 'h.exportOff', grave: true, when: ({ on }) => on === true, fixed: { version: '$version' }, fields: [REASON] },
      ],
    }],
  },
  {
    id: 'configuration', level: 'tenant', group: 'access', title: 's.configuration', intro: 'i.configuration',
    blocks: [
      {
        kind: 'ask', id: 'bundle', title: 's.bundle', hint: 'h.bundle',
        actions: [
          { id: 'export', method: 'POST', path: '/bundle/export', title: 'a.export', hint: 'h.export', answer: 'file' },
          { id: 'take', method: 'POST', path: '/bundle', title: 'a.takeBundle', hint: 'h.takeBundle', answer: 'show', fields: [{ name: 'bundle', label: 'l.bundleFile', kind: 'file' }] },
          { id: 'compare', method: 'POST', path: '/bundle/compare', title: 'a.compare', hint: 'h.compare', answer: 'show', fields: [{ name: 'digest', label: 'l.digest', kind: 'text', from: 'last.digest' }] },
          { id: 'ask', method: 'POST', path: '/bundle/changes', title: 'a.importBundle', hint: 'h.importBundle', fields: [{ name: 'digest', label: 'l.digest', kind: 'text', from: 'last.digest' }, REASON] },
          { id: 'rollback', method: 'POST', path: '/bundle/rollback', title: 'a.rollback', hint: 'h.rollback', grave: true, fields: [REASON] },
        ],
      },
      { kind: 'ask', id: 'archive', title: 's.archive', hint: 'h.archive', actions: [{ id: 'archive', method: 'POST', path: '/archive/changes', title: 'a.askArchive', hint: 'h.askArchive', fields: [REASON] }] },
      {
        kind: 'list', id: 'history', title: 's.imports', read: get('/bundle/history'), next: BY_CURSOR,
        columns: [col('l.time', 'at', 'time'), col('l.who', 'by'), col('l.state', 'state', 'state'), col('l.wanted', 'wanted', 'code'), col('l.before', 'before', 'code'), col('l.kept', 'kept', 'list'), col('l.change', 'changeId', 'code')],
        rowActions: [{ id: 'compare', method: 'POST', path: '/bundle/compare', title: 'a.compareBefore', answer: 'show', fixed: { digest: '$before' } }],
      },
    ],
  },
];
