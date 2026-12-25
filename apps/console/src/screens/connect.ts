import { REASON, get, type Field, type Screen } from '../definition.js';

const VERSION = { version: '$version' } as const;
const DRAFT = '/connect/drafts/:id';
const words = (name: string, label: Field['label'], more: Partial<Field> = {}): Field => ({ name, label, kind: 'text', ...more });

/** The wizard is one block with a view of its own. What it asks the API for is written down here like everywhere else, so that whoever may not ask for it does not see it. */
export const connectScreens: readonly Screen[] = [
  {
    id: 'connect', level: 'tenant', group: 'content', title: 's.connect', intro: 'i.connect',
    blocks: [
      {
        kind: 'wizard', id: 'wizard', title: 's.drafts', hint: 'h.drafts', read: get('/connect/drafts'),
        actions: [
          { id: 'open', method: 'GET', path: DRAFT, title: 'c.open', answer: 'show' },
          { id: 'begin', method: 'POST', path: '/connect/drafts', title: 'c.begin', fields: [words('title', 'c.draftTitle'), words('pack', 'c.pack')] },
          { id: 'save', method: 'PUT', path: DRAFT, title: 'c.save', fixed: VERSION, fields: [words('content', 'l.content', { kind: 'json' })] },
          { id: 'remove', method: 'POST', path: `${DRAFT}/remove`, title: 'c.remove', fixed: VERSION, grave: true },
          { id: 'source', method: 'POST', path: `${DRAFT}/source`, title: 'c.read', fixed: VERSION, fields: [words('document', 'c.document', { kind: 'long', optional: true }), words('url', 'c.url', { optional: true }), words('tools', 'c.tools', { kind: 'flag' })] },
          { id: 'connection', method: 'POST', path: `${DRAFT}/connection`, title: 'c.askConnection', fixed: VERSION, fields: [REASON] },
          { id: 'preview', method: 'POST', path: `${DRAFT}/preview`, title: 'c.preview', fields: [words('operation', 'c.operation'), words('arguments', 'c.arguments', { kind: 'json' }), words('subjectId', 'c.subject', { optional: true }), words('real', 'c.real', { kind: 'flag' })] },
          { id: 'sandbox', method: 'POST', path: `${DRAFT}/sandbox`, title: 'c.trial', fields: [words('talk', 'c.talk', { kind: 'json' }), words('locale', 'c.locale', { optional: true }), words('anonymous', 'c.anonymous', { kind: 'flag' })] },
          { id: 'submit', method: 'POST', path: `${DRAFT}/changes`, title: 'c.submit', fixed: VERSION, fields: [REASON] },
        ],
      },
    ],
  },
];
