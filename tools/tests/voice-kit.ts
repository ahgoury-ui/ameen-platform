/** A customer who speaks in the chat of the shop, with the offline provider in place of a real one: every sentence goes the whole way, as sound and back. */
import assert from 'node:assert/strict';
import { figuresOf, voiceWords } from '@ameen/channels';
import { platformScope, tenantScope, withTenant, type HeardWords, type Tenant } from '@ameen/kernel';
import { madeUpSound, saidIn } from '@ameen/server';
import type { Heard, Talker } from './channel-scenario.js';
import type { Answer } from '../lib/http-client.mjs';
import { key, type World } from './server-helpers.js';

export const SHOP = 'demo-shop';
export const soundOf = (said: HeardWords, seconds?: number): string => Buffer.from(madeUpSound(said, seconds)).toString('base64');
export const wordsIn = (answer: Answer): string => saidIn(Buffer.from(answer.json.sound, 'base64'))?.text ?? '';

export async function inTenant<T>(world: World, run: () => Promise<T>, tenant = SHOP): Promise<T> {
  const found = (await world.server.modules.store.platform.tenants.get(platformScope(), tenantScope(tenant).tenantId))?.tenant as Tenant;
  return withTenant(found, run);
}
/** As two people of the tenant decided it. */
export const turnOn = async (world: World, settings: object = { provider: 'offline', minutesPerDay: 60 }, replaces = 0, tenant = SHOP): Promise<void> =>
  inTenant(world, () => world.server.modules.voice.settings.set(tenantScope(tenant), settings, { actor: { kind: 'staff', id: 'demo-admin' }, changeId: 'c', replaces }), tenant);

export interface VoiceTalker extends Talker {
  readonly session: string;
  /** Says it, and hears the answer only when `listens`. */
  speak(said: HeardWords, options?: { readonly listens?: boolean; readonly after?: string | null }): Promise<{ readonly json: any; readonly spoken: string }>;
  post(path: string, body: object): Promise<Answer>;
  /** The question that was spoken to its end last. */
  readonly question: () => string | undefined;
}

export async function voiceTalker(world: World, { token, locale = 'en', agrees = true }: { readonly token?: string; readonly locale?: string; readonly agrees?: boolean } = {}): Promise<VoiceTalker> {
  const session = await world.session(SHOP, token);
  const post = (path: string, body: object): Promise<Answer> => world.call(SHOP, path, { body: { sessionId: session, ...body }, ...(token === undefined ? {} : { token }) });
  if (agrees) assert.equal((await post('/v1/voice/start', { version: '1' })).status, 200);
  let question: string | undefined;
  /** Everything of an answer, part by part, as somebody hears it who always wants to go on. */
  const hearAll = async (turnId: string): Promise<string> => {
    const parts: string[] = [];
    for (let part = 0, count = 1; part < count; part += 1) {
      const answer = await post('/v1/voice/speak', { turnId, part });
      assert.equal(answer.status, 200, answer.text);
      count = answer.json.parts;
      parts.push(wordsIn(answer).replace(`\n${voiceWords('goOn', locale)}`, ''));
    }
    return parts.join('\n');
  };
  const speak: VoiceTalker['speak'] = async (said, { listens = true, after = question } = {}) => {
    const { status, json: heard, text } = await post('/v1/voice/listen', { sound: soundOf(said), locale });
    assert.equal(status, 200, text);
    const { text: words, certainty, proof } = heard;
    const turn = await post('/v1/chat', { idempotencyKey: key(), locale, input: { kind: 'text', text: words, heard: { proof, ...(certainty === undefined ? {} : { certainty }), ...(after ? { after } : {}) } } });
    assert.equal(turn.status, 200, turn.text);
    const asked = (turn.json.ui as any[]).flatMap((card) => card.actions ?? []).find((action) => action.id === 'confirm')?.value?.question;
    const spoken = listens ? await hearAll(turn.json.turnId) : '';
    question = listens ? asked : undefined;
    return { json: turn.json, spoken };
  };
  const told = async (text: string): Promise<Heard> => {
    const { json, spoken } = await speak({ text, certainty: 0.95 });
    for (const figure of figuresOf(json.text)) assert.ok(figuresOf(spoken).includes(figure), `${figure} is spoken: ${spoken}`);
    return { text: json.text, choices: (json.ui as any[]).flatMap((card) => (card.actions ?? []).map(({ label }: { label: string }) => label)) };
  };
  return { name: 'voice', session, post, speak, question: () => question, say: told, choose: (label) => told(label.toLowerCase()), outcomes: (id) => world.outcomes(SHOP, id) };
}
