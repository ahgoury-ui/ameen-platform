/** What an auditor from outside asks for: the receipts, the laws and standards beside the platform with their gaps, and signed packs of evidence. */
import { BY_BEFORE, BY_CURSOR, col, get, type Field, type Screen } from '../definition.js';

const DAYS: readonly Field[] = [{ name: 'from', label: 'l.firstDay', kind: 'text', hint: 'h.dayInUtc' }, { name: 'to', label: 'l.lastDay', kind: 'text', hint: 'h.dayInUtc' }];

export const evidenceScreens: readonly Screen[] = [
  {
    id: 'receipts', level: 'tenant', group: 'watch', title: 's.receipts', intro: 'i.receipts',
    blocks: [{
      kind: 'list', id: 'receipts', title: 's.receiptList', hint: 'h.receiptList', read: get('/receipts'), next: BY_BEFORE,
      columns: [
        col('l.number', 'sequence', 'count'), col('l.time', 'recordedAt', 'time'), col('l.action', 'body.requestedActionId', 'code'), col('l.outcome', 'body.outcome', 'state'), col('l.decision', 'body.policy.effect', 'state'),
        col('l.settledAt', 'body.stage', 'state'), col('l.rulesUsed', 'body.policy.version', 'code'), col('l.system', 'body.execution.target', 'code'), col('l.who', 'body.actor.id'), col('l.failure', 'body.errorCode', 'code'), col('l.request', 'body.id', 'code'),
      ],
    }],
  },
  {
    id: 'evidence', level: 'tenant', group: 'watch', title: 's.evidence', intro: 'i.evidence',
    blocks: [
      {
        kind: 'list', id: 'frameworks', title: 's.frameworks', hint: 'h.frameworks', read: get('/evidence/frameworks'),
        columns: [col('l.name', 'name', 'english'), col('l.kind', 'kind', 'english'), col('l.clauses', 'rows', 'count'), col('l.contributes', 'fit.platform', 'count'), col('l.gaps', 'fit.not_met', 'count'), col('l.forCustomer', 'fit.customer', 'count'), col('l.confirmedInText', 'mark.confirmed', 'count'), col('l.note', 'note', 'english')],
        rowActions: [
          { id: 'clauses', method: 'GET', path: '/evidence/frameworks/:id', title: 'a.clauses', answer: 'clauses' },
          { id: 'make', method: 'POST', path: '/evidence/packs', title: 'a.makeEvidence', hint: 'h.makeEvidence', fixed: { framework: '$id' }, fields: DAYS, answer: 'download' },
        ],
      },
      { kind: 'ask', id: 'integrity', title: 's.integrity', hint: 'h.integrity', actions: [{ id: 'verify', method: 'POST', path: '/audit/verify', title: 'a.verify', hint: 'h.verify', answer: 'show' }] },
      {
        kind: 'list', id: 'packs', title: 's.evidencePacks', hint: 'h.evidencePacks', read: get('/evidence/packs'), next: BY_CURSOR,
        columns: [col('l.framework', 'framework', 'code'), col('l.firstDay', 'from', 'day'), col('l.lastDay', 'to', 'day'), col('l.state', 'state', 'state'), col('l.begun', 'startedAt', 'time'), col('l.made', 'madeAt', 'time'), col('l.records', 'records', 'count'), col('l.who', 'madeBy.id'), col('l.digest', 'digest', 'code')],
      },
    ],
  },
];
