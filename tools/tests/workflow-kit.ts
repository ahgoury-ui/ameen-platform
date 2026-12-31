/** A workflow a tenant writes itself, for the tests of a running platform: staff decide on what the customer wants to say to the shop, and it is sent once they have looked into it. */
import type { JsonObject } from '@ameen/kernel';

export const PRAISE = {
  id: 'x-praise', title: { en: 'Praise for the shop', ar: 'إطراء للمتجر' }, description: 'Asks for the words, has staff agree, and sends them once they were looked into.', start: 'words', patterns: ['praise for the shop'],
  steps: [
    { id: 'words', kind: 'ask', slots: [{ name: 'comment', type: 'string', required: true, description: 'What the customer wants to say.', prompt: { en: 'What would you like to say?', ar: 'ماذا تود أن تقول؟' } }], next: 'agree' },
    { id: 'agree', kind: 'approval', covers: 'send', within: '48h', next: 'look', onRefused: 'no', onExpired: 'no' },
    { id: 'look', kind: 'wait', event: 'looked-into', within: '30d', next: 'send', onExpired: 'no' },
    { id: 'send', kind: 'action', action: 'support.submit_feedback', arguments: { comment: { from: '/words/comment' } }, next: 'done', onFailure: 'person' },
    { id: 'done', kind: 'end', text: { en: 'The shop has your words.', ar: 'وصلت كلماتك إلى المتجر.' } },
    { id: 'no', kind: 'end', text: { en: 'The shop did not take it.', ar: 'لم يقبل المتجر ذلك.' } },
    { id: 'person', kind: 'handoff', queue: 'service', text: { en: 'A colleague will look at it.', ar: 'سينظر أحد الزملاء في الأمر.' } },
  ],
} as const;

/** The content of the change that puts workflows of its own in force for a tenant of the generic pack. */
export const adding = (...add: readonly object[]): JsonObject => ({ overlay: { format: 1, pack: 'generic', packVersion: '1.0.0', workflows: { add } } }) as unknown as JsonObject;
