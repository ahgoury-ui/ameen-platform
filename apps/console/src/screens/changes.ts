/** Changes that wait for a second person: the same at the host of a tenant and at the platform's own. */
import { BY_CURSOR, col, get, type Action, type ListBlock } from '../definition.js';

export const STATUSES = ['pending', 'approved', 'rejected', 'applying', 'applied', 'failed', 'expired'] as const;

/** What was agreed to here is a file, for whoever asked for it and for a day. The API says until when, to nobody else. */
const FETCH: Action = { id: 'fetch', method: 'POST', path: '/archive', title: 'a.fetchArchive', hint: 'h.fetchArchive', fixed: { change: '$id' }, answer: 'download', when: ({ fetchUntil }) => typeof fetchUntil === 'string' && Date.now() <= Date.parse(fetchUntil) };

export function changeActions(prefix: string): readonly Action[] {
  const first = get(`${prefix}/changes/:id`);
  return [
    { id: 'look', method: 'GET', path: `${prefix}/changes/:id`, title: 'a.look', answer: 'show' },
    {
      id: 'decide', method: 'POST', path: `${prefix}/changes/:id/decision`, title: 'a.decide', hint: 'h.decide', first, when: ({ status }) => status === 'pending',
      fields: [{ name: 'approve', label: 'l.approve', kind: 'choice', choices: ['yes', 'no'] }, { name: 'note', label: 'l.note', kind: 'long', optional: true }],
      body: ({ approve, ...rest }) => ({ ...rest, approve: approve === 'yes' }),
    },
    { id: 'apply', method: 'POST', path: `${prefix}/changes/:id/apply`, title: 'a.apply', hint: 'h.apply', first, when: ({ status }) => status === 'approved' },
    // Of the platform there is no archive.
    ...(prefix === '' ? [FETCH] : []),
  ];
}

export function changeList(prefix = '', given: Partial<ListBlock> = {}): ListBlock {
  return {
    kind: 'list', id: 'changes', title: 's.changes', hint: 'h.changes', read: get(`${prefix}/changes`), next: BY_CURSOR,
    filters: [{ name: 'status', label: 'l.status', kind: 'choice', choices: STATUSES, optional: true }],
    columns: [col('l.kind', 'kind', 'code'), col('l.subject', 'subject', 'code'), col('l.reason', 'reason'), col('l.askedBy', 'maker.id'), col('l.askedAt', 'createdAt', 'time'), col('l.status', 'status', 'state'), col('l.decidedBy', 'decision.by.id'), col('l.failure', 'failure', 'code')],
    rowActions: changeActions(prefix),
    ...given,
  };
}

/** The members of a ledger record that everybody looks for. */
/** What a signed report found, one row for each pack and language. */
export const VERDICTS = [col('l.model', 'model', 'code'), col('l.pack', 'pack', 'code'), col('l.version', 'version', 'code'), col('l.language', 'language', 'state'), col('l.verdict', 'verdict', 'state'), col('l.right', 'right', 'count'), col('l.ofCases', 'total', 'count'), col('l.failedCases', 'failedCases', 'list'), col('l.sameNow', 'current', 'flag'), col('l.madeAt', 'madeAt', 'time'), col('l.signature', 'signed', 'state')];
export const RECORDED = [col('l.number', 'sequence', 'count'), col('l.time', 'recordedAt', 'time'), col('l.kind', 'body.type', 'code'), col('l.who', 'body.actor.id'), col('l.subject', 'body.subject', 'code')];

