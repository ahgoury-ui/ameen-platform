/** What is waiting, what was done, and whether the record of it is whole. The auditor's part of the console, and where everybody begins. */
import { BY_BEFORE, BY_CURSOR, col, get, type Action, type ListBlock, type Screen } from '../definition.js';
import { decisionsBlock } from './workflows.js';
import { RECORDED, VERDICTS, changeList } from './changes.js';

const MODES = ['normal', 'safe', 'stopped'];
export const switchAction = (path: string): Action => ({ id: 'switch', method: 'PUT', path, title: 'a.switch', hint: 'h.switch', grave: true, fields: [{ name: 'mode', label: 'l.mode', kind: 'choice', choices: MODES, from: 'mode' }, { name: 'reason', label: 'l.reason', kind: 'long' }] });

export const heldBlock: ListBlock = {
  kind: 'list', id: 'held', title: 's.held', hint: 'h.held', read: get('/held-actions'), next: BY_CURSOR,
  columns: [col('l.action', 'action.id', 'code'), col('l.risk', 'action.riskTier', 'state'), col('l.values', 'args', 'code'), col('l.customer', 'customerId'), col('l.askedAt', 'createdAt', 'time'), col('l.until', 'expiresAt', 'time')],
  rowActions: [{ id: 'answer', method: 'POST', path: '/held-actions/:id', title: 'a.answer', hint: 'h.answerHeld', fields: [{ name: 'accepted', label: 'l.letItRun', kind: 'choice', choices: ['yes', 'no'] }], body: ({ accepted }) => ({ accepted: accepted === 'yes' }), answer: 'show' }],
};
export const unfinishedBlock: ListBlock = {
  kind: 'list', id: 'unfinished', title: 's.unfinished', hint: 'h.unfinished', read: get('/unfinished-actions'), next: BY_CURSOR,
  columns: [col('l.action', 'actionId', 'code'), col('l.why', 'reason', 'state'), col('l.outcome', 'outcome', 'state'), col('l.system', 'execution', 'code'), col('l.request', 'requestId', 'code'), col('l.time', 'startedAt', 'time')],
  rowActions: [{ id: 'settle', method: 'POST', path: '/unfinished-actions/:id', title: 'a.settle', hint: 'h.settle', fields: [{ name: 'carriedOut', label: 'l.carriedOut', kind: 'choice', choices: ['yes', 'no'] }, { name: 'note', label: 'l.howKnown', kind: 'long', hint: 'h.howKnown' }], body: ({ carriedOut, note }) => ({ carriedOut: carriedOut === 'yes', note: note ?? '' }) }],
};
export const reviewBlock: ListBlock = {
  kind: 'list', id: 'review', title: 's.review', hint: 'h.review', read: get('/break-glass'), fixed: { review: 'due' }, next: BY_CURSOR,
  columns: [col('l.who', 'by.id'), col('l.kind', 'kind', 'code'), col('l.reason', 'reason'), col('l.time', 'createdAt', 'time'), col('l.uses', 'uses', 'count')],
  rowActions: [{ id: 'review', method: 'POST', path: '/break-glass/:id/review', title: 'a.review', hint: 'h.reviewIt', fields: [{ name: 'justified', label: 'l.justified', kind: 'choice', choices: ['yes', 'no'] }, { name: 'note', label: 'l.note', kind: 'long' }], body: ({ justified, note }) => ({ justified: justified === 'yes', note: note ?? '' }) }],
};
const auditBlock: ListBlock = {
  kind: 'list', id: 'records', title: 's.records', hint: 'h.records', read: get('/audit'), next: BY_BEFORE,
  columns: [...RECORDED, col('l.content', 'body.data', 'code')],
  actions: [{ id: 'verify', method: 'POST', path: '/audit/verify', title: 'a.verify', hint: 'h.verify', answer: 'show' }],
};

export const watchScreens: readonly Screen[] = [
  {
    id: 'overview', level: 'tenant', group: 'watch', title: 's.overview', intro: 'i.overview',
    blocks: [
      { kind: 'facts', id: 'switch', title: 's.switch', hint: 'h.switchNow', read: get('/switches'), facts: [col('l.mode', 'mode', 'state')], actions: [switchAction('/switches')] },
      changeList('', { id: 'waiting', title: 's.waiting', fixed: { status: 'pending' }, filters: [] }),
      decisionsBlock, heldBlock, unfinishedBlock, reviewBlock,
    ],
  },
  {
    id: 'approvals', level: 'tenant', group: 'watch', title: 's.approvals', intro: 'i.approvals',
    blocks: [changeList()],
  },
  {
    id: 'model-evidence', level: 'tenant', group: 'watch', title: 's.modelEvidence', intro: 'i.modelEvidence',
    blocks: [
      { kind: 'facts', id: 'may', title: 's.mayPropose', hint: 'h.mayPropose', read: get('/models/evidence'), facts: [col('l.mayPropose', 'mayProposeChanges', 'flag')] },
      {
        kind: 'list', id: 'models', title: 's.modelLife', hint: 'h.concerning', read: get('/models/evidence'), items: 'models',
        columns: [col('l.model', 'model', 'code'), col('l.provider', 'provider', 'code'), col('l.route', 'route', 'code'), col('l.status', 'stage', 'stage'), col('l.since', 'since', 'time'), col('l.answers', 'answers', 'flag'), col('v.shadow', 'shadowAt', 'time'), col('v.canary', 'canaryAt', 'time'), col('v.promoted', 'promotedAt', 'time')],
      },
      { kind: 'list', id: 'verdicts', title: 's.verdicts', hint: 'h.verdicts', read: get('/models/evidence'), items: 'verdicts', columns: VERDICTS },
    ],
  },
  { id: 'audit', level: 'tenant', group: 'watch', title: 's.audit', intro: 'i.audit', blocks: [auditBlock] },
  {
    id: 'break-glass', level: 'tenant', group: 'watch', title: 's.breakGlass', intro: 'i.breakGlass',
    blocks: [
      reviewBlock,
      {
        kind: 'list', id: 'grants', title: 's.grants', read: get('/break-glass'), next: BY_CURSOR, hint: 'h.grants',
        columns: [col('l.who', 'by.id'), col('l.kind', 'kind', 'code'), col('l.reason', 'reason'), col('l.time', 'createdAt', 'time'), col('l.until', 'expiresAt', 'time'), col('l.uses', 'uses', 'count'), col('l.review', 'review', 'state'), col('l.reviewedBy', 'reviewed.by.id')],
        actions: [{ id: 'open', method: 'POST', path: '/break-glass', title: 'a.openGrant', hint: 'h.openGrant', grave: true, fields: [{ name: 'kind', label: 'l.kindOfChange', kind: 'text', start: 'policy.rule_set.activate' }, { name: 'subject', label: 'l.subject', kind: 'text', optional: true }, { name: 'reason', label: 'l.reason', kind: 'long' }, { name: 'minutes', label: 'l.minutes', kind: 'number', optional: true }] }],
        rowActions: [
          { id: 'use', method: 'POST', path: '/break-glass/:id/use', title: 'a.useGrant', hint: 'h.useGrant', grave: true, check: { ...get('/changes/:id'), typed: 'changeId' }, when: ({ closedAt, uses, maxUses }) => closedAt === undefined && Number(uses) < Number(maxUses), fields: [{ name: 'changeId', label: 'l.change', kind: 'text' }] },
          { id: 'close', method: 'POST', path: '/break-glass/:id/close', title: 'a.closeGrant', when: ({ closedAt }) => closedAt === undefined },
        ],
      },
    ],
  },
];
