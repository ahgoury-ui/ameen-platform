/** What was used, what a plan makes of it, and the invoices: of its own for a tenant, of everybody for the operator. */
import { BY_CURSOR, REASON, col, get, type Column, type Screen } from '../definition.js';

const NOW = get('/plan');
const CLOSED = get('/plan/periods');
const LINES = [col('l.measure', 'what', 'state'), col('l.used', 'used', 'count'), col('l.included', 'included', 'count'), col('l.charged', 'above', 'count'), col('l.price', 'price'), col('l.amount', 'amount'), col('l.currency', 'currency')] as const;
const used = (before: string): Column[] => [col('l.conversations', `${before}conversations`, 'count'), col('l.turnsUsed', `${before}turns`, 'count'), col('l.actionsDone', `${before}actions`, 'count'), col('l.voiceMinutes', `${before}voiceMinutes`, 'count'), col('l.callMinutes', `${before}callMinutes`, 'count')];
const PLAN = '{\n  "id": "my-plan",\n  "title": { "en": "", "ar": "" },\n  "edition": "cloud",\n  "currency": "XTS",\n  "fee": "0",\n  "features": ["voice", "whatsapp"],\n  "measures": {\n    "conversations": { "included": 1000, "above": { "price": "0" } }\n  }\n}';
const PRESENT = { names: { id: 'tenantId' } } as const;

export const planScreens: readonly Screen[] = [
  {
    id: 'plan', level: 'tenant', group: 'rules', title: 's.plan', intro: 'i.plan',
    blocks: [
      {
        kind: 'facts', id: 'now', title: 's.planNow', hint: 'h.planNow', read: NOW,
        facts: [col('l.plan', 'plan.title', 'title'), col('l.version', 'plan.version'), col('l.edition', 'plan.edition', 'state'), col('l.validFrom', 'since'), col('l.fee', 'plan.fee'), col('l.currency', 'plan.currency'), col('l.features', 'plan.features', 'list')],
      },
      { kind: 'list', id: 'measures', title: 's.included', hint: 'h.included', read: NOW, items: 'measures', columns: [col('l.measure', 'measure', 'state'), col('l.used', 'used', 'count'), col('l.included', 'included', 'count'), col('l.status', 'standing', 'state'), col('l.above', 'then', 'state'), col('l.price', 'price')] },
      {
        kind: 'facts', id: 'figures', title: 's.usedNow', hint: 'h.usedNow', read: NOW,
        facts: [col('l.month', 'period'), ...used('figures.'), col('l.readsDone', 'figures.reads', 'count'), col('l.takenOff', 'figures.takenOff', 'count'), col('l.late', 'figures.late', 'count'), col('l.soFar', 'soFar.total'), col('l.allCounted', 'complete', 'flag')],
      },
      { kind: 'list', id: 'channels', title: 's.byChannel', hint: 'h.byChannel', read: NOW, items: 'channels', columns: [col('l.channel', 'channel', 'state'), col('l.messages', 'messages', 'count')] },
      { kind: 'list', id: 'later', title: 's.laterPlans', hint: 'h.laterPlans', read: NOW, items: 'later', columns: [col('l.validFrom', 'from'), col('l.plan', 'plan.title', 'title'), col('l.version', 'plan.version'), col('l.fee', 'plan.fee'), col('l.currency', 'plan.currency')] },
      {
        kind: 'list', id: 'closed', title: 's.closedMonths', hint: 'h.closedMonths', read: CLOSED,
        columns: [col('l.month', 'period'), col('l.plan', 'plan.title', 'title'), ...used('figures.'), col('l.late', 'figures.late', 'count'), col('l.total', 'bill.total'), col('l.currency', 'bill.currency'), col('l.invoice', 'invoice.state', 'state'), col('l.statement', 'record')],
      },
      { kind: 'list', id: 'lines', title: 's.invoiceLines', hint: 'h.invoiceLines', read: CLOSED, items: 'lines', columns: [col('l.month', 'period'), ...LINES] },
    ],
  },
];

export const billingScreens: readonly Screen[] = [
  {
    id: 'billing', level: 'platform', group: 'platform', title: 's.billing', intro: 'i.billing',
    blocks: [
      {
        kind: 'list', id: 'usage', title: 's.usageOfTenants', hint: 'h.usageOfTenants', read: get('/platform/usage'), next: BY_CURSOR,
        columns: [col('l.tenant', 'name'), col('l.id', 'tenantId', 'code'), col('l.plan', 'plan.id', 'code'), col('l.version', 'plan.version'), ...used('figures.'), col('l.beyondPlan', 'beyondPlan', 'list')],
        rowActions: [{
          id: 'give', method: 'POST', path: '/platform/tenants/:id/plan', ...PRESENT, title: 'a.givePlan', hint: 'h.givePlan',
          fields: [{ name: 'plan', label: 'l.plan', kind: 'text', from: 'plan.id', optional: true }, { name: 'version', label: 'l.version', kind: 'number', from: 'plan.version', optional: true }, { name: 'from', label: 'l.validFrom', kind: 'text', from: 'period', hint: 'h.month' }, { name: 'account', label: 'l.account', kind: 'text', from: 'account', hint: 'h.account', optional: true }, REASON],
        }],
      },
      {
        kind: 'list', id: 'models', title: 's.modelCosts', hint: 'h.modelCosts', read: get('/platform/usage'), next: BY_CURSOR,
        columns: [col('l.tenant', 'name'), col('l.month', 'lastClosed.period'), col('l.calls', 'lastClosed.models.calls', 'count'), col('l.tokensIn', 'lastClosed.models.inputTokens', 'count'), col('l.tokensOut', 'lastClosed.models.outputTokens', 'count'), col('l.cost', 'lastClosed.models.costs', 'list')],
      },
      {
        kind: 'facts', id: 'time', title: 's.closingTime', hint: 'h.closingTime', read: get('/platform/usage'),
        facts: [col('l.timeKept', 'time.kept', 'time'), col('l.timeDoubted', 'time.doubted', 'time')],
        actions: [{ id: 'today', method: 'POST', path: '/platform/usage/time', title: 'a.sayToday', hint: 'h.sayToday', fields: [{ name: 'today', label: 'l.today', kind: 'text', hint: 'h.today' }, REASON] }],
      },
      {
        kind: 'list', id: 'plans', title: 's.plans', hint: 'h.plans', read: get('/platform/plans'),
        columns: [col('l.id', 'id', 'code'), col('l.version', 'version'), col('l.plan', 'title', 'title'), col('l.edition', 'edition', 'state'), col('l.fee', 'fee'), col('l.currency', 'currency'), col('l.features', 'features', 'list'), col('l.content', 'measures', 'code')],
        actions: [{ id: 'add', method: 'POST', path: '/platform/plans', title: 'a.addPlan', hint: 'h.addPlan', fields: [{ name: 'plan', label: 'l.plan', kind: 'json', start: PLAN }, REASON] }],
      },
      {
        kind: 'list', id: 'invoices', title: 's.invoices', hint: 'h.invoices', read: get('/platform/invoices'), next: BY_CURSOR,
        columns: [col('l.month', 'invoice.period'), col('l.tenant', 'invoice.customer.name'), col('l.account', 'invoice.customer.account'), col('l.total', 'invoice.total'), col('l.currency', 'invoice.currency'), col('l.status', 'state', 'state'), col('l.since', 'at', 'time'), col('l.id', 'invoice.id', 'code')],
        rowActions: [
          { id: 'take', method: 'GET', path: '/platform/invoices/:id', names: { id: 'invoice.id' }, title: 'a.takeInvoice', hint: 'h.takeInvoice', answer: 'file' },
          { id: 'outcome', method: 'POST', path: '/platform/invoices/:id/outcome', names: { id: 'invoice.id' }, title: 'a.invoiceOutcome', hint: 'h.invoiceOutcome', when: ({ state }) => state !== 'made' && state !== 'sending', fields: [{ name: 'outcome', label: 'l.invoiceOutcome', kind: 'choice', choices: ['accepted', 'paid', 'refused', 'not_known'] }, REASON] },
        ],
      },
    ],
  },
];
