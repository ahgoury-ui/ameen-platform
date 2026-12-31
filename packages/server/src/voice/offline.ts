/**
 * Speech without a provider and without a network: what it "hears" is written beside the sound, in
 * a chunk of its own, and what it "speaks" is a quiet tone with the words beside it. For tests, the
 * demonstration and the simulator. The sound of a real microphone has no such chunk, and it
 * understands none of it.
 */
import type { HeardWords, SpeechPort } from '@ameen/kernel';
import { makeWave, readWave, tone } from './wav.js';

export const OFFLINE = 'offline';
/** The name of the chunk: letters no other writer of such files uses. */
const CHUNK = 'amsp';

/** A sound in which this is said, for whoever plays the customer. */
export const madeUpSound = (said: HeardWords, seconds = 1): Uint8Array => makeWave(tone(seconds), { [CHUNK]: new TextEncoder().encode(JSON.stringify(said)) });

/** What is said in a made-up sound. */
export function saidIn(bytes: Uint8Array): HeardWords | undefined {
  const written = readWave(bytes)?.beside.get(CHUNK);
  if (!written) return undefined;
  try {
    const { text, certainty } = JSON.parse(new TextDecoder().decode(written)) as Record<string, unknown>;
    return typeof text === 'string' ? { text, ...(typeof certainty === 'number' ? { certainty } : {}) } : undefined;
  } catch {
    return undefined;
  }
}

export function createOfflineSpeech(): SpeechPort {
  return Object.freeze({
    features: Object.freeze({ hears: true, speaks: true, certainty: true }),
    hear: async (_scope, { sound }) => saidIn(sound.bytes) ?? { text: '' },
    speak: async (_scope, { text }) => ({ type: 'audio/wav', bytes: madeUpSound({ text }, Math.min(2, 0.2 + text.length / 400)) }),
  } satisfies SpeechPort);
}
