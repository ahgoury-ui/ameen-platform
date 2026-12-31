/** Requests of customers that wait for a person: the lists, what whoever has one can do in it, and the queues with the change that names them. */
import { BY_CURSOR, REASON, col, get, type Action, type Field, type Json, type ListBlock, type Row, type Screen } from '../definition.js';

const ONE = '/cases/:id';
const mine = (row: Row): boolean => row['yours'] === true;
const note = (hint: Field['hint']): Field => ({ name: 'note', label: 'l.note', kind: 'long', optional: true, ...(hint === undefined ? {} : { hint }) });

/** One of them is opened in place of the lists. What can be done in it stands `inside`: the view of it asks for these and for nothing else. */
const ACTS: readonly Action[] = [
  { id: 'open', method: 'GET', path: ONE, title: 'y.open', answer: 'case' },
  { id: 'take', method: 'POST', path: `${ONE}/take`, title: 'y.take', inside: true, when: ({ state }) => state === 'waiting' },
  { id: 'message', method: 'POST', path: `${ONE}/message`, title: 'y.send', inside: true, when: mine, fields: [{ name: 'text', label: 'y.yourAnswer', kind: 'long' }, { name: 'key', label: 'l.id', kind: 'text' }, { name: 'belongs', label: 'y.belongs', kind: 'flag' }, { name: 'suggestion', label: 'y.suggestions', kind: 'text', optional: true }] },
  { id: 'suggestions', method: 'POST', path: `${ONE}/suggestions`, title: 'y.suggest', inside: true, when: mine },
  { id: 'still', method: 'POST', path: `${ONE}/still`, title: 'y.still', inside: true, when: mine },
  { id: 'note', method: 'POST', path: `${ONE}/note`, title: 'a.note', inside: true, when: mine, fields: [{ name: 'text', label: 'l.note', kind: 'long', hint: 'y.noteHint' }] },
  {
    id: 'put-back', method: 'POST', path: `${ONE}/put-back`, title: 'y.putBack', hint: 'y.putBackHint', inside: true, when: mine, first: get('/handoff'), shows: [],
    fields: [{ name: 'queue', label: 'l.queue', kind: 'choice', among: 'first.settings.queues', none: 'y.sameQueue', optional: true }, note('y.noteHint')],
  },
  { id: 'end', method: 'POST', path: `${ONE}/end`, title: 'y.end', hint: 'y.endHint', grave: true, inside: true, when: mine, fields: [{ name: 'as', label: 'y.endAs', kind: 'choice', choices: ['solved', 'to_assistant'] }, note('y.noteHint')] },
];

const list = (id: string, state: string, more: Pick<ListBlock, 'title' | 'hint' | 'columns'> & Partial<ListBlock>): ListBlock => ({
  kind: 'list', id, read: get('/cases'), fixed: { state }, next: BY_CURSOR, filters: [{ name: 'queue', label: 'l.queueName', kind: 'text', optional: true }], rowActions: ACTS, ...more,
});
const QUEUE = [col('l.queue', 'title', 'title'), col('l.queueName', 'queue', 'code')] as const;
const WHY = col('l.why', 'reasons.0.why', 'state');

/** What a new set of queues starts from, so that whoever changes one line gets no further than that line. */
const FIRST: Json = { queues: [{ name: 'service', title: { en: 'Customer service', ar: 'خدمة العملاء' } }], standard: 'service', waitHours: 72, answerMinutes: 15 };
const isOn = ({ settings }: Row): boolean => typeof settings === 'object' && settings !== null;

export const caseScreens: readonly Screen[] = [
  {
    id: 'cases', level: 'tenant', group: 'serve', title: 's.cases', intro: 'i.cases',
    blocks: [
      list('waiting', 'waiting', { title: 's.casesWaiting', hint: 'h.casesWaiting', news: true, columns: [...QUEUE, WHY, col('y.since', 'since', 'time'), col('y.lastWrote', 'last.at', 'time')] }),
      list('taken', 'taken', { title: 's.casesTaken', hint: 'h.casesTaken', columns: [...QUEUE, col('y.yours', 'yours', 'flag'), col('y.holder', 'holder.id'), col('y.holds', 'holder.since', 'time'), col('y.owed', 'owedSince', 'time')] }),
      list('closed', 'closed', { title: 's.casesClosed', hint: 'h.casesClosed', columns: [...QUEUE, WHY, col('l.outcome', 'end', 'state'), col('y.since', 'since', 'time'), col('l.endedAt', 'endedAt', 'time')] }),
    ],
  },
  {
    id: 'handoff', level: 'tenant', group: 'access', title: 's.handoff', intro: 'i.handoff',
    blocks: [{
      kind: 'facts', id: 'queues', title: 's.queues', hint: 'h.queues', read: get('/handoff'),
      facts: [col('l.queues', 'settings.queues', 'code'), col('y.standard', 'settings.standard', 'code'), col('y.waitHours', 'settings.waitHours', 'count'), col('y.answerMinutes', 'settings.answerMinutes', 'count')],
      actions: [
        { id: 'change', method: 'POST', path: '/handoff/changes', title: 'y.changeQueues', hint: 'y.changeQueuesHint', shows: [col('y.keeps', 'keeps', 'title')], fixed: { version: '$version' }, fields: [{ name: 'settings', label: 'l.settings', kind: 'json', hint: 'y.settingsHint', from: 'settings', start: JSON.stringify(FIRST, null, 2) }, REASON] },
        { id: 'off', method: 'POST', path: '/handoff/off', title: 'y.off', hint: 'y.offHint', grave: true, when: isOn, fixed: { version: '$version' }, fields: [REASON] },
      ],
    }],
  },
];
