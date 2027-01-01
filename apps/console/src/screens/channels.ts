/** The channels through another company, WhatsApp, the voice and the telephone: whether each is on, what passes through its provider, and the way to turn it on and off. */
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
  {
    id: 'voice', level: 'tenant', group: 'access', title: 's.voice', intro: 'i.voice',
    blocks: [
      {
        kind: 'facts', id: 'voice', title: 's.voiceChannel', hint: 'h.voiceChannel', read: get('/voice'),
        facts: [col('l.isOn', 'on', 'flag'), col('l.speechProvider', 'settings.provider', 'code'), col('l.minutesPerDay', 'settings.minutesPerDay', 'count'), col('l.speechChoices', 'choices', 'list'), col('l.passes', 'passes', 'title')],
        actions: [
          {
            id: 'set', method: 'POST', path: '/voice/changes', title: 'a.setVoice', hint: 'h.setVoice', shows: [col('l.passes', 'passes', 'title')], fixed: { version: '$version' },
            fields: [
              { name: 'provider', label: 'l.speechProvider', kind: 'text', hint: 'h.speechProvider', from: 'settings.provider' },
              { name: 'minutesPerDay', label: 'l.minutesPerDay', kind: 'number', hint: 'h.minutesPerDay', from: 'settings.minutesPerDay' }, REASON,
            ],
          },
          { id: 'off', method: 'POST', path: '/voice/off', title: 'a.voiceOff', hint: 'h.voiceOff', grave: true, when: ({ on }) => on === true, fields: [REASON] },
        ],
      },
    ],
  },
  {
    id: 'calls', level: 'tenant', group: 'access', title: 's.telephone', intro: 'i.telephone',
    blocks: [
      {
        kind: 'facts', id: 'calls', title: 's.callsChannel', hint: 'h.callsChannel', read: get('/calls'),
        facts: [col('l.isOn', 'on', 'flag'), col('l.lineProvider', 'provider', 'code'), col('l.callNumber', 'settings.number', 'code'), col('l.minutesPerDay', 'settings.minutesPerDay', 'count'), col('l.answerPath', 'answerPath', 'code'), col('l.eventPath', 'eventPath', 'code'), col('l.signatureSecretRef', 'settings.signatureSecretRef', 'code'), col('l.linePublicKey', 'settings.publicKey', 'code'), col('l.passes', 'passes', 'title')],
        actions: [
          {
            id: 'set', method: 'POST', path: '/calls/changes', title: 'a.setCalls', hint: 'h.setCalls', shows: [col('l.passes', 'passesBy.vonage', 'title')], fixed: { version: '$version' },
            fields: [
              { name: 'number', label: 'l.callNumber', kind: 'text', hint: 'h.callNumber', from: 'settings.number' }, reference('signatureSecretRef', 'l.signatureSecretRef', 'h.signatureSecretRef'),
              { name: 'minutesPerDay', label: 'l.minutesPerDay', kind: 'number', hint: 'h.callMinutes', from: 'settings.minutesPerDay' }, REASON,
            ],
          },
          {
            id: 'setTelnyx', method: 'POST', path: '/calls/changes', title: 'a.setCallsTelnyx', hint: 'h.setCallsTelnyx', shows: [col('l.passes', 'passesBy.telnyx', 'title')], fixed: { version: '$version', provider: 'telnyx' },
            fields: [
              { name: 'number', label: 'l.callNumber', kind: 'text', hint: 'h.callNumber', from: 'settings.number' }, reference('publicKey', 'l.linePublicKey', 'h.linePublicKey'),
              { name: 'minutesPerDay', label: 'l.minutesPerDay', kind: 'number', hint: 'h.callMinutes', from: 'settings.minutesPerDay' }, REASON,
            ],
          },
          { id: 'off', method: 'POST', path: '/calls/off', title: 'a.callsOff', hint: 'h.callsOff', grave: true, when: ({ on }) => on === true, fields: [REASON] },
        ],
      },
    ],
  },
];
