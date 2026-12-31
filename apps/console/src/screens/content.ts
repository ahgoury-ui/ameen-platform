/** What the assistant offers, the systems it reaches, and the rules it keeps. */
import { BY_BEFORE, BY_CURSOR, REASON, col, get, type Field, type Screen } from '../definition.js';

const CONNECTOR = '{\n  "id": "shop-system",\n  "kind": "rest",\n  "displayName": "Shop system",\n  "region": "local",\n  "location": "https://api.shop.example",\n  "readOnly": false,\n  "enabled": true,\n  "settings": { "operations": {} }\n}';
const BINDING = '{\n  "actionId": "orders.track_order",\n  "version": "1",\n  "source": "tenant",\n  "target": { "kind": "connector", "ref": "shop-system", "operation": "listOrders" },\n  "argumentMapping": [],\n  "resultMapping": [],\n  "approval": { "state": "pending" },\n  "secrets": {}\n}';
const OVERLAY = '{\n  "format": 1,\n  "pack": "generic",\n  "packVersion": "1.0.0",\n  "actions": { "disable": [] }\n}';
const KINDS_OF_ROUTE = '{\n  "allowedRoutes": "*",\n  "budgets": "unlimited"\n}';
const RULE_SET: Field = { name: 'content', label: 'l.ruleSet', kind: 'json' };

export const contentScreens: readonly Screen[] = [
  {
    id: 'packs', level: 'tenant', group: 'content', title: 's.packs', intro: 'i.packs',
    blocks: [
      {
        kind: 'list', id: 'packs', title: 's.packs', read: get('/packs'),
        columns: [col('l.pack', 'id', 'code'), col('l.version', 'version', 'code'), col('l.signed', 'verified', 'flag'), col('l.overlay', 'overlay.overlay', 'code'), col('l.fits', 'versions', 'code'), col('l.problem', 'problem')],
        actions: [{ id: 'propose', method: 'POST', path: '/overlays/changes', title: 'a.changeOverlay', hint: 'h.changeOverlay', fields: [{ name: 'overlay', label: 'l.overlay', kind: 'json', start: OVERLAY }, REASON] }],
      },
      { kind: 'list', id: 'proposals', title: 's.overlayProposals', read: get('/overlays/proposals'), next: BY_CURSOR, columns: [col('l.pack', 'pack', 'code'), col('l.digest', 'digest', 'code'), col('l.overlay', 'overlay', 'code')] },
    ],
  },
  {
    id: 'actions', level: 'tenant', group: 'content', title: 's.actions', intro: 'i.actions',
    blocks: [
      { kind: 'list', id: 'actions', title: 's.actions', read: get('/actions'), columns: [col('l.title', 'title', 'title'), col('l.action', 'id', 'code'), col('l.access', 'access', 'state'), col('l.risk', 'riskTier', 'state'), col('l.confirmation', 'confirmation', 'state'), col('l.boundBy', 'binding.source', 'state'), col('l.system', 'binding.target', 'code')] },
      {
        kind: 'list', id: 'bindings', title: 's.bindings', hint: 'h.bindings', read: get('/bindings'), next: BY_CURSOR,
        columns: [col('l.action', 'id', 'code'), col('l.system', 'value.target', 'code'), col('l.state', 'state', 'state'), col('l.change', 'changeId', 'code'), col('l.since', 'decidedAt', 'time')],
        actions: [{ id: 'bind', method: 'POST', path: '/bindings/changes', title: 'a.bind', hint: 'h.secondPerson', fields: [{ name: 'binding', label: 'l.binding', kind: 'json', start: BINDING }, REASON] }],
        rowActions: [
          { id: 'rebind', method: 'POST', path: '/bindings/changes', title: 'a.change', hint: 'h.secondPerson', fields: [{ name: 'binding', label: 'l.binding', kind: 'json', from: 'value' }, REASON] },
          { id: 'revoke', method: 'POST', path: '/bindings/revoke', title: 'a.revoke', hint: 'h.revokeBinding', grave: true, fixed: { id: '$id' }, when: ({ state }) => state === 'approved' },
        ],
      },
    ],
  },
  {
    id: 'connectors', level: 'tenant', group: 'content', title: 's.connectors', intro: 'i.connectors',
    blocks: [{
      kind: 'list', id: 'connectors', title: 's.connectors', read: get('/connectors'), next: BY_CURSOR,
      columns: [col('l.name', 'value.displayName'), col('l.id', 'id', 'code'), col('l.kind', 'value.kind', 'code'), col('l.address', 'value.location', 'code'), col('l.region', 'value.region', 'code'), col('l.readOnly', 'value.readOnly', 'flag'), col('l.state', 'state', 'state'), col('l.since', 'decidedAt', 'time')],
      actions: [{ id: 'connect', method: 'POST', path: '/connectors/changes', title: 'a.connect', hint: 'h.connect', fields: [{ name: 'connector', label: 'l.connector', kind: 'json', start: CONNECTOR }, REASON] }],
      rowActions: [
        { id: 'change', method: 'POST', path: '/connectors/changes', title: 'a.change', hint: 'h.secondPerson', fields: [{ name: 'connector', label: 'l.connector', kind: 'json', from: 'value' }, REASON] },
        { id: 'revoke', method: 'POST', path: '/connectors/revoke', title: 'a.revoke', hint: 'h.revokeConnector', grave: true, fixed: { id: '$id' }, when: ({ state }) => state === 'approved' },
      ],
    }],
  },
  {
    id: 'policies', level: 'tenant', group: 'rules', title: 's.policies', intro: 'i.policies',
    blocks: [
      { kind: 'facts', id: 'active', title: 's.activeRules', read: get('/policies'), facts: [col('l.version', 'active.version', 'code'), col('l.digest', 'active.digest', 'code'), col('l.since', 'active.activatedAt', 'time'), col('l.setBy', 'active.activatedBy.id'), col('l.authority', 'active.authority.kind', 'state')] },
      {
        kind: 'rules', id: 'editor', title: 's.ruleEditor', hint: 'h.ruleEditor', read: get('/policy-start'),
        actions: [
          { id: 'check', method: 'POST', path: '/policies/check', title: 'q.check', fields: [RULE_SET] },
          { id: 'effect', method: 'POST', path: '/policies/effect', title: 'q.make', fields: [RULE_SET, { name: 'days', label: 'q.days', kind: 'number', optional: true }] },
          { id: 'save', method: 'POST', path: '/policies', title: 'q.store', fields: [RULE_SET] },
          { id: 'ask', method: 'POST', path: '/policies/:version/changes', title: 'a.activateRules', fields: [REASON] },
        ],
      },
      {
        kind: 'list', id: 'stored', title: 's.storedRules', read: get('/policies'), next: BY_CURSOR,
        columns: [col('l.version', 'version', 'code'), col('l.digest', 'digest', 'code'), col('l.writtenBy', 'storedBy.id'), col('l.time', 'storedAt', 'time')],
        actions: [{ id: 'store', method: 'POST', path: '/policies', title: 'a.storeRules', hint: 'h.storeRules', first: get('/policy-start'), shows: [col('l.startsFrom', 'first.from', 'state')], fields: [{ name: 'content', label: 'l.ruleSet', kind: 'json', from: 'first.start' }] }],
        rowActions: [
          { id: 'look', method: 'GET', path: '/policies/:version', title: 'a.look', answer: 'show' },
          { id: 'activate', method: 'POST', path: '/policies/:version/changes', title: 'a.activateRules', hint: 'h.secondPerson', fields: [REASON] },
          { id: 'first', method: 'POST', path: '/policies/:version/first', title: 'a.firstRules', hint: 'h.firstRules' },
        ],
      },
    ],
  },
  {
    id: 'models', level: 'tenant', group: 'rules', title: 's.models', intro: 'i.models',
    blocks: [{
      kind: 'facts', id: 'limits', title: 's.limits', read: get('/models'),
      facts: [col('l.inForce', 'settings', 'code'), col('l.own', 'own', 'code'), col('l.tokensToday', 'spent.day.tokens', 'count'), col('l.costToday', 'spent.day.cost'), col('l.tokensMonth', 'spent.month.tokens', 'count'), col('l.costMonth', 'spent.month.cost')],
      actions: [{ id: 'set', method: 'PUT', path: '/models', title: 'a.setLimits', hint: 'h.setLimits', fixed: { version: '$version' }, fields: [{ name: 'settings', label: 'l.limits', kind: 'json', from: 'own', start: KINDS_OF_ROUTE }, REASON] }],
    }],
  },
  {
    id: 'usage', level: 'tenant', group: 'rules', title: 's.usage', intro: 'i.usage',
    blocks: [{
      kind: 'list', id: 'calls', title: 's.calls', read: get('/usage'), next: BY_BEFORE,
      columns: [col('l.time', 'at', 'time'), col('l.task', 'task', 'code'), col('l.route', 'route', 'code'), col('l.model', 'model', 'code'), col('l.outcome', 'outcome', 'state'), col('l.tokensIn', 'inputTokens', 'count'), col('l.tokensOut', 'outputTokens', 'count'), col('l.cost', 'cost')],
    }],
  },
];
