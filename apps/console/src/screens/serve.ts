/** Conversations and the people a tenant serves. */
import { BY_CURSOR, REASON, col, get, type Screen } from '../definition.js';
import { heldBlock, unfinishedBlock } from './watch.js';

const REQUEST_TYPES = ['access', 'rectification', 'erasure', 'portability'];
const open = ({ status }: { readonly [name: string]: unknown }): boolean => status === 'open' || status === 'in_progress';

export const serveScreens: readonly Screen[] = [
  {
    id: 'conversations', level: 'tenant', group: 'serve', title: 's.conversations', intro: 'i.conversations',
    blocks: [
      {
        kind: 'list', id: 'turns', title: 's.turns', hint: 'h.turns', read: { method: 'POST', path: '/conversations/search' }, fixed: { limit: 25 }, next: { from: 'cursor', as: 'before' },
        filters: [{ name: 'sessionId', label: 'l.conversation', kind: 'text', optional: true }],
        columns: [col('l.message', 'turnId', 'code'), col('l.conversation', 'sessionId', 'code'), col('l.state', 'state', 'state'), col('l.outcome', 'trace.status', 'state'), col('l.way', 'trace.strategy', 'state'), col('l.grounding', 'trace.grounding', 'state'), col('l.steps', 'trace.routes', 'code'), col('l.modelCalls', 'trace.modelCalls', 'count'), col('l.guard', 'trace.guard', 'code')],
      },
      heldBlock, unfinishedBlock,
    ],
  },
  {
    id: 'data-requests', level: 'tenant', group: 'people', title: 's.dataRequests', intro: 'i.dataRequests',
    blocks: [{
      kind: 'list', id: 'requests', title: 's.dataRequests', hint: 'h.dataRequests', read: get('/data-requests'), next: BY_CURSOR,
      filters: [{ name: 'status', label: 'l.status', kind: 'choice', choices: ['open', 'in_progress', 'completed', 'rejected'], optional: true }],
      columns: [col('l.request', 'id', 'code'), col('l.type', 'type', 'state'), col('l.customer', 'subjectId'), col('l.status', 'status', 'state'), col('l.receivedAt', 'receivedAt', 'time'), col('l.dueAt', 'dueAt', 'time'), col('l.clock', 'clock.state', 'state'), col('l.assignee', 'assignee')],
      actions: [{ id: 'record', method: 'POST', path: '/data-requests', title: 'a.recordRequest', hint: 'h.recordRequest', fields: [{ name: 'subjectId', label: 'l.customer', kind: 'text' }, { name: 'type', label: 'l.type', kind: 'choice', choices: REQUEST_TYPES }, { name: 'channel', label: 'l.channel', kind: 'text', start: 'email' }] }],
      rowActions: [
        { id: 'assign', method: 'POST', path: '/data-requests/:id/assign', title: 'a.assign', when: open, fields: [{ name: 'assignee', label: 'l.assignee', kind: 'text', from: 'assignee' }] },
        { id: 'note', method: 'POST', path: '/data-requests/:id/note', title: 'a.note', when: open, fields: [{ name: 'text', label: 'l.note', kind: 'long' }] },
        { id: 'fulfil', method: 'POST', path: '/data-requests/:id/fulfil', title: 'a.fulfil', hint: 'h.fulfil', grave: true, when: open, fields: [{ name: 'summary', label: 'l.summary', kind: 'long', optional: true }], answer: 'show' },
        { id: 'reject', method: 'POST', path: '/data-requests/:id/reject', title: 'a.reject', grave: true, when: open, fields: [REASON] },
      ],
    }],
  },
  {
    id: 'consent', level: 'tenant', group: 'people', title: 's.consent', intro: 'i.consent',
    blocks: [
      {
        kind: 'list', id: 'texts', title: 's.consentTexts', read: get('/consent'), next: BY_CURSOR,
        columns: [col('l.purpose', 'purpose', 'code'), col('l.version', 'version', 'code'), col('l.status', 'status', 'state'), col('l.text', 'texts', 'title'), col('l.writtenBy', 'createdBy.id'), col('l.since', 'activatedAt', 'time')],
        actions: [{ id: 'write', method: 'POST', path: '/consent/versions', title: 'a.writeText', hint: 'h.writeText', fields: [{ name: 'purpose', label: 'l.purpose', kind: 'text' }, { name: 'version', label: 'l.version', kind: 'text' }, { name: 'en', label: 'l.textEn', kind: 'long' }, { name: 'ar', label: 'l.textAr', kind: 'long', optional: true }], body: ({ en, ar, ...rest }) => ({ ...rest, texts: { en: en ?? '', ...(ar === undefined ? {} : { ar }) } }) }],
        rowActions: [{ id: 'activate', method: 'POST', path: '/consent/changes', title: 'a.activateText', hint: 'h.activateText', when: ({ status }) => status === 'draft', fixed: { purpose: '$purpose', version: '$version' }, fields: [REASON] }],
      },
      { kind: 'ask', id: 'lookup', title: 's.consentLookup', hint: 'h.consentLookup', actions: [{ id: 'lookup', method: 'POST', path: '/consent/lookup', title: 'a.lookup', fields: [{ name: 'subjectId', label: 'l.customer', kind: 'text' }], answer: 'show' }] },
    ],
  },
  {
    id: 'retention', level: 'tenant', group: 'people', title: 's.retention', intro: 'i.retention',
    blocks: [{
      kind: 'facts', id: 'schedule', title: 's.schedule', hint: 'h.schedule', read: get('/retention'),
      facts: [col('l.inForce', 'schedule.rules', 'code'), col('l.setBy', 'schedule.updatedBy.id'), col('l.since', 'schedule.updatedAt', 'time'), col('l.askedByPacks', 'packs', 'code'), col('l.kindsOfData', 'targets', 'list')],
      actions: [{ id: 'change', method: 'POST', path: '/retention/changes', title: 'a.changeRetention', hint: 'h.changeRetention', fields: [{ name: 'rules', label: 'l.daysByKind', kind: 'json', hint: 'h.daysByKind', from: 'schedule.rules', start: '{ "ledger": 2000 }' }, REASON] }],
    }],
  },
];
