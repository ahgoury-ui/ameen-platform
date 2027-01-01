/** What the assistant may answer from: the tenant's documents and pages, and the answers people wrote. */
import { comparedOf } from '../pictures.js';
import { REASON, at, col, get, type Field, type Row, type Screen } from '../definition.js';

const LABELS: Field = { name: 'labels', label: 'l.docLabels', kind: 'lines', hint: 'h.docLabels', from: 'labels', optional: true };
const UNTIL: Field = { name: 'expiresAt', label: 'l.expires', kind: 'text', hint: 'h.expires', from: 'expiresAt', optional: true };
const LANGUAGE: Field = { name: 'locale', label: 'l.language', kind: 'text', hint: 'h.language', from: 'locale', optional: true };
const ID: Field = { name: 'source', label: 'l.id', kind: 'text', hint: 'h.shortName' };
const TITLE: Field = { name: 'title', label: 'l.title', kind: 'text', from: 'title', hint: 'h.docTitle' };
const FILE: Field = { name: 'file', label: 'l.document', kind: 'document', hint: 'h.document' };
const FILE_OR_PICTURE: Field = { ...FILE, hint: 'h.documentOrPicture', pictures: true };
const withPictures = (answer: Row): boolean => answer['pictures'] === true;
const ADDRESS: readonly Field[] = [
  { name: 'url', label: 'l.address', kind: 'text', from: 'address', hint: 'h.pageAddress' }, { name: 'refreshHours', label: 'l.refreshHours', kind: 'number', from: 'refreshHours', hint: 'h.refreshHours', optional: true },
];
const REPLACE = { source: '$id', replace: true } as const;
/** The name of a file and its text are asked for as one. */
const withFile = ({ file, ...rest }: Row): Row => ({ ...rest, ...(file as Row) });
const there = ({ state }: Row): boolean => state !== 'withdrawn';
/** Read from an address, where addresses are read. Where they are not, its next version is a file. */
const fromPage = (row: Row): boolean => there(row) && row['address'] !== null && row['addresses'] === true;
const TEXT = get('/knowledge/sources/:id/text');
/** Figures read from pictures that wait to be compared, or were, in a text that is not used yet. */
const figuresIn = (row: Row): number => Number(at(row, 'waiting.scanned.figures') ?? 0);
const fromPictures = (row: Row): boolean => typeof (at(row, 'waiting.scanned.file') ?? at(row, 'active.scanned.file')) === 'string';

export const knowledgeScreens: readonly Screen[] = [{
  id: 'knowledge', level: 'tenant', group: 'content', title: 's.knowledge', intro: 'i.knowledge',
  blocks: [
    {
      kind: 'list', id: 'sources', title: 's.sources', hint: 'h.sources', read: get('/knowledge/sources'),
      columns: [
        col('l.title', 'title'), col('l.id', 'id', 'code'), col('l.state', 'state', 'state'), col('l.checkedAt', 'checkedAt', 'time'), col('l.lastTry', 'lastTry', 'state'), col('l.lastTryAt', 'lastTryAt', 'time'), col('l.trouble', 'problem', 'state'),
        col('l.nextWaits', 'waits', 'flag'), col('l.figuresOpen', 'figuresOpen', 'count'), col('l.docLabels', 'labels', 'list'), col('l.expires', 'expiresAt', 'time'), col('l.byMeaning', 'byMeaning', 'flag'), col('l.address', 'address', 'code'),
      ],
      actions: [
        { id: 'add-file', method: 'POST', path: '/knowledge/sources', title: 'a.addFile', hint: 'h.addSource', when: (answer) => !withPictures(answer), early: true, fields: [ID, TITLE, FILE, LANGUAGE, LABELS, UNTIL], body: withFile },
        { id: 'add-file-or-picture', method: 'POST', path: '/knowledge/sources', title: 'a.addFile', hint: 'h.addSource', when: withPictures, fields: [ID, TITLE, FILE_OR_PICTURE, LANGUAGE, LABELS, UNTIL], body: withFile },
        { id: 'add-page', method: 'POST', path: '/knowledge/sources', title: 'a.addPage', hint: 'h.addPage', when: ({ addresses }) => addresses === true, fields: [ID, TITLE, ...ADDRESS, LANGUAGE, LABELS, UNTIL] },
      ],
      rowActions: [
        { id: 'read', method: 'GET', path: '/knowledge/sources/:id/text', title: 'a.readText', answer: 'passages', when: there },
        { id: 'read-used', method: 'GET', path: '/knowledge/sources/:id/text', title: 'a.readUsed', answer: 'passages', fixed: { version: 'active' }, when: ({ waits, inUse }) => waits === true && inUse === true },
        { id: 'compare', method: 'POST', path: '/knowledge/sources/:id/figures', title: 'a.compareFigures', hint: 'h.compareFigures', first: TEXT, when: (row) => row['waits'] === true && figuresIn(row) > 0, fixed: { version: '$first.version' }, fields: [{ name: 'figures', label: 'l.figuresOpen', kind: 'figures' }], body: comparedOf },
        { id: 'use', method: 'POST', path: '/knowledge/sources/:id/changes', title: 'a.useSource', hint: 'h.useSource', first: TEXT, when: ({ waits, figuresOpen }) => waits === true && !(Number(figuresOpen) > 0), fields: [REASON] },
        { id: 'refresh', method: 'POST', path: '/knowledge/sources/:id/refresh', title: 'a.refresh', hint: 'h.refresh', when: fromPage },
        { id: 'next-file', method: 'POST', path: '/knowledge/sources', title: 'a.nextFile', hint: 'h.nextVersion', when: (row) => there(row) && !fromPage(row) && !withPictures(row), fixed: REPLACE, fields: [TITLE, FILE, LANGUAGE, LABELS, UNTIL], body: withFile },
        { id: 'next-file-or-picture', method: 'POST', path: '/knowledge/sources', title: 'a.nextFile', hint: 'h.nextVersion', when: (row) => there(row) && !fromPage(row) && withPictures(row), fixed: REPLACE, fields: [TITLE, FILE_OR_PICTURE, LANGUAGE, LABELS, UNTIL], body: withFile },
        { id: 'next-page', method: 'POST', path: '/knowledge/sources', title: 'a.change', hint: 'h.nextVersion', when: fromPage, fixed: REPLACE, fields: [TITLE, ...ADDRESS, LANGUAGE, LABELS, UNTIL] },
        { id: 'original', method: 'GET', path: '/knowledge/sources/:id/original', title: 'a.original', answer: 'original', when: fromPictures },
        { id: 'look', method: 'GET', path: '/knowledge/sources/:id', title: 'a.look', answer: 'show' },
        { id: 'withdraw', method: 'POST', path: '/knowledge/sources/:id/withdraw', title: 'a.withdraw', hint: 'h.withdrawSource', grave: true, when: there, fields: [REASON] },
      ],
    },
    {
      kind: 'ask', id: 'try', title: 's.tryQuestion', hint: 'h.tryQuestion',
      actions: [{ id: 'try', method: 'POST', path: '/knowledge/search', title: 'a.tryQuestion', answer: 'passages', fields: [{ name: 'text', label: 'l.question', kind: 'long' }, LANGUAGE, { ...LABELS, hint: 'h.tryLabels' }] }],
    },
    {
      kind: 'list', id: 'answers', title: 's.answers', hint: 'h.answers', read: get('/knowledge/answers'),
      columns: [col('l.id', 'id', 'code'), col('l.questions', 'questions', 'list'), col('l.text', 'text'), col('l.state', 'state', 'state'), col('l.language', 'locale', 'code'), col('l.restsOn', 'sources', 'list'), col('l.docLabels', 'labels', 'list'), col('l.expires', 'expiresAt', 'time')],
      actions: [{ id: 'write', method: 'POST', path: '/knowledge/answers/changes', title: 'a.writeAnswer', hint: 'h.writeAnswer', fields: answerFields(true) }],
      rowActions: [
        { id: 'change', method: 'POST', path: '/knowledge/answers/changes', title: 'a.change', hint: 'h.writeAnswer', fixed: { answer: '$id' }, fields: answerFields(false) },
        { id: 'stop', method: 'POST', path: '/knowledge/answers/:id/withdraw', title: 'a.withdraw', hint: 'h.withdrawAnswer', grave: true, fields: [REASON] },
      ],
    },
  ],
}];

function answerFields(isNew: boolean): readonly Field[] {
  return [
    ...(isNew ? [{ ...ID, name: 'answer' }] : []), { name: 'questions', label: 'l.questions', kind: 'lines', from: 'questions', hint: 'h.questions' }, { name: 'text', label: 'l.answerText', kind: 'long', from: 'text' },
    LANGUAGE, { name: 'sources', label: 'l.restsOn', kind: 'lines', from: 'sources', hint: 'h.restsOn', optional: true }, LABELS, UNTIL, REASON,
  ];
}
