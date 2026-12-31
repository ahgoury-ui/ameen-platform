/** The channel by which customers write from WhatsApp: whether it is on, what passes through its provider, and the way to turn it on and off. */
import { REASON, col, get, type Field, type Screen } from '../definition.js';
import type { TextKey } from '../texts/en.js';

const reference = (name: string, label: TextKey, hint: TextKey): Field => ({ name, label, kind: 'text', hint, from: `settings.${name}` });

export const channelScreens: readonly Screen[] = [
  {
    id: 'whatsapp', level: 'tenant', group: 'access', title: 's.whatsapp', intro: 'i.whatsapp',
    blocks: [
      {
        kind: 'facts', id: 'channel', title: 's.whatsappChannel', hint: 'h.whatsappChannel', read: get('/whatsapp'),
        facts: [col('l.isOn', 'on', 'flag'), col('l.numberId', 'settings.numberId', 'code'), col('l.webhook', 'webhook', 'code'), col('l.webhookWordRef', 'settings.webhookWordRef', 'code'), col('l.appSecretRef', 'settings.appSecretRef', 'code'), col('l.accessTokenRef', 'settings.accessTokenRef', 'code'), col('l.passes', 'passes', 'title')],
        actions: [
          {
            id: 'set', method: 'POST', path: '/whatsapp/changes', title: 'a.setWhatsapp', hint: 'h.setWhatsapp', shows: [col('l.passes', 'passes', 'title')], fixed: { version: '$version' },
            fields: [
              { name: 'numberId', label: 'l.numberId', kind: 'text', hint: 'h.numberId', from: 'settings.numberId' },
              reference('webhookWordRef', 'l.webhookWordRef', 'h.webhookWordRef'), reference('appSecretRef', 'l.appSecretRef', 'h.appSecretRef'), reference('accessTokenRef', 'l.accessTokenRef', 'h.accessTokenRef'), REASON,
            ],
          },
          { id: 'off', method: 'POST', path: '/whatsapp/off', title: 'a.whatsappOff', hint: 'h.whatsappOff', grave: true, when: ({ on }) => on === true, fields: [REASON] },
        ],
      },
      {
        kind: 'ask', id: 'number', title: 's.whatsappNumber', hint: 'h.whatsappNumber',
        actions: [{ id: 'find', method: 'POST', path: '/whatsapp/number', title: 'a.lookup', answer: 'show', fields: [{ name: 'number', label: 'l.telephone', kind: 'text', hint: 'h.telephone' }] }],
      },
    ],
  },
];
