/** The channels through another company, WhatsApp, the voice and the telephone: asked for by one person, decided by whoever is responsible for privacy, and turned off by either of them at once. */
import type { JsonObject } from '@ameen/kernel';
import { actorOf, type ControlPlaneDeps } from '../deps.js';
import { NONE } from '../input.js';
import { CALLS_KIND, VOICE_KIND, WHATSAPP_KIND } from '../kinds.js';
import { routes, type Route } from '../route.js';

export function channelRoutes(deps: ControlPlaneDeps): readonly Route[] {
  return [...writtenAndSpoken(deps), ...callRoutes(deps)];
}

function writtenAndSpoken({ whatsapp, voice, policy: { approvals } }: ControlPlaneDeps): readonly Route[] {
  return routes('tenant', 'channels', [
    {
      method: 'GET', path: '/whatsapp', permission: ['tenant.manage', 'privacy.manage', 'security.manage', 'audit.read'], writes: false, input: NONE,
      summary: 'Whether customers can write by WhatsApp, with which number, where its secrets lie, and what passes through its provider.',
      run: async ({ scope }) => ({ ...(await whatsapp.settings.view(scope)), webhook: whatsapp.webhook, passes: whatsapp.passes }),
    },
    {
      method: 'POST', path: '/whatsapp/changes', permission: ['tenant.manage'], writes: true, input: { numberId: 'text', appSecretRef: 'text', webhookWordRef: 'text', accessTokenRef: 'text', version: 'integer', reason: 'reason' },
      summary: 'Asks for customers to be answered by WhatsApp, with references to the secrets. The change says what passes through its provider, and whoever is responsible for privacy decides.',
      async run({ scope, input, by }) {
        const settings = whatsapp.settings.check(scope, Object.fromEntries(['numberId', 'appSecretRef', 'webhookWordRef', 'accessTokenRef'].map((name) => [name, input.text(name)]))) as JsonObject;
        return { change: await approvals.submit(scope, { kind: WHATSAPP_KIND, payload: { settings, replaces: input.integer('version'), passes: { ...whatsapp.passes } }, reason: input.text('reason'), maker: by }) };
      },
    },
    {
      method: 'POST', path: '/whatsapp/off', permission: ['tenant.manage', 'privacy.manage', 'security.manage'], writes: true, input: { reason: 'reason' },
      summary: 'Turns the channel off, by one person and at once. Nothing more is taken from the provider or sent to it. To turn it on again takes two people.',
      run: async ({ scope, input, by }) => ({ wasOn: await whatsapp.settings.off(scope, { actor: actorOf(by), reason: input.text('reason') }) }),
    },
    {
      method: 'POST', path: '/whatsapp/number', permission: ['privacy.manage'], writes: false, personal: { what: 'whatsapp', clearWith: 'privacy.manage' }, input: { number: 'text' },
      summary: 'Under which id the platform knows whoever writes from a number, for a data request of theirs. It says nothing about whether anybody did.',
      run: async ({ scope, input }) => ({ customer: await whatsapp.find(scope, input.text('number')) }),
    },
    {
      method: 'GET', path: '/voice', permission: ['tenant.manage', 'privacy.manage', 'security.manage', 'audit.read'], writes: false, input: NONE,
      summary: 'Whether customers can speak in the chat of the site, through which provider and for how long a day, which providers there are, and what passes through one.',
      run: async ({ scope }) => ({ ...(await voice.settings.view(scope)), choices: [...voice.choices()], passes: voice.passes }),
    },
    {
      method: 'POST', path: '/voice/changes', permission: ['tenant.manage'], writes: true, input: { provider: 'text', minutesPerDay: 'integer', version: 'integer', reason: 'reason' },
      summary: 'Asks for customers to be able to speak. The change says what passes through the provider, and whoever is responsible for privacy decides.',
      async run({ scope, input, by }) {
        const settings = voice.settings.check(scope, { provider: input.text('provider'), minutesPerDay: input.integer('minutesPerDay') }) as JsonObject;
        return { change: await approvals.submit(scope, { kind: VOICE_KIND, payload: { settings, replaces: input.integer('version'), passes: { ...voice.passes } }, reason: input.text('reason'), maker: by }) };
      },
    },
    {
      method: 'POST', path: '/voice/off', permission: ['tenant.manage', 'privacy.manage', 'security.manage'], writes: true, input: { reason: 'reason' },
      summary: 'Turns the voice off, by one person and at once. Nothing more is heard or spoken, and customers go on in writing. To turn it on again takes two people.',
      run: async ({ scope, input, by }) => ({ wasOn: await voice.settings.off(scope, { actor: actorOf(by), reason: input.text('reason') }) }),
    },
  ]);
}

function callRoutes({ calls, policy: { approvals } }: ControlPlaneDeps): readonly Route[] {
  return routes('tenant', 'channels', [
    {
      method: 'GET', path: '/calls', permission: ['tenant.manage', 'privacy.manage', 'security.manage', 'audit.read'], writes: false, input: NONE,
      summary: 'Whether customers can call, at which number, through which provider and for how long a day, how its requests are known, and what passes through it. Of every provider there is, the words that would be approved.',
      async run({ scope }) {
        const view = await calls.settings.view(scope);
        const { settings } = view as { readonly settings: { readonly provider?: string } | null };
        return { ...view, provider: settings && (settings.provider ?? 'vonage'), answerPath: calls.answerPath, eventPath: calls.eventPath, passes: calls.passesFor?.(settings) ?? calls.passes, passesBy: { ...calls.passesBy } };
      },
    },
    {
      method: 'POST', path: '/calls/changes', permission: ['tenant.manage'], writes: true, input: { provider: 'text?', number: 'text', signatureSecretRef: 'text?', publicKey: 'text?', minutesPerDay: 'integer', version: 'integer', reason: 'reason' },
      summary: 'Asks for calls to be answered: for Vonage, which it is when no provider is named, with a reference to the secret; for Telnyx with the public key. The change says what passes through the provider of the line, and whoever is responsible for privacy decides.',
      async run({ scope, input, by }) {
        const settings = calls.settings.check(scope, { number: input.text('number'), minutesPerDay: input.integer('minutesPerDay'), ...Object.fromEntries(['provider', 'signatureSecretRef', 'publicKey'].filter((name) => input.has(name)).map((name) => [name, input.text(name)])) }) as JsonObject;
        return { change: await approvals.submit(scope, { kind: CALLS_KIND, payload: { settings, replaces: input.integer('version'), passes: { ...(calls.passesFor?.(settings) ?? calls.passes) } }, reason: input.text('reason'), maker: by }) };
      },
    },
    {
      method: 'POST', path: '/calls/off', permission: ['tenant.manage', 'privacy.manage', 'security.manage'], writes: true, input: { reason: 'reason' },
      summary: 'Turns the telephone off, by one person and at once. No call is taken, and one that goes on ends at its next step. To turn it on again takes two people.',
      run: async ({ scope, input, by }) => ({ wasOn: await calls.settings.off(scope, { actor: actorOf(by), reason: input.text('reason') }) }),
    },
  ]);
}
