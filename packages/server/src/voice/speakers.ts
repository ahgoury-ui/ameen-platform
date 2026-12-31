/** Everybody who can hear and speak in this deployment: the providers of the operator, each behind a way out of its own, and the offline one outside of production. */
import { createOutbound, type Resolver, type Transport } from '@ameen/action-gateway';
import type { CryptoRegistry } from '@ameen/kernel';
import type { Speaker } from './index.js';
import { OFFLINE, createOfflineSpeech } from './offline.js';
import { createHttpSpeech, type HttpSpeechDeps } from './over-http.js';
import type { SpeechProvider } from './providers.js';

export interface SpeakersDeps {
  readonly transport: Transport;
  readonly resolver: Resolver;
  readonly secrets: HttpSpeechDeps['secrets'];
  readonly crypto: Pick<CryptoRegistry, 'randomToken'>;
  readonly production: boolean;
}

export function speakersOf(providers: readonly SpeechProvider[], { transport, resolver, secrets, crypto, production }: SpeakersDeps): readonly Speaker[] {
  const made = providers.map((provider): Speaker => {
    // The operator named this address, so it may be a private one. What connectors may reach is not opened by it, nor the other way round.
    const outbound = createOutbound({ transport, resolver, allow: [{ origin: new URL(provider.address).origin }] });
    return { name: provider.name, ...(provider.region === undefined ? {} : { region: provider.region }), port: createHttpSpeech({ provider, outbound, secrets, production, newBoundary: () => `part-${crypto.randomToken(24)}` }) };
  });
  return production ? made : [...made, { name: OFFLINE, inside: true, port: createOfflineSpeech() }];
}
