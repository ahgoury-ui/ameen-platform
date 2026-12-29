/** The export of security events with its real settings, ledger, secrets and way out; only the receivers and the clock are stand-ins. */
import { createOutbound, type TransportReply, type TransportRequest } from '@ameen/action-gateway';
import { createManualClock, cryptoRegistry, tenantScope, type ActorRef, type JsonObject, type ManualClock, type StoragePort, type TenantScope } from '@ameen/kernel';
import { createSecrets, envSecrets } from '@ameen/model-gateway';
import { MemoryStore, type StoreAdapter } from '@ameen/store';
import { createLocalSigner, createTrust, type Trust } from '@ameen/trust';
import { createSecurityExport, type SecurityExport } from '../src/security-export/index.js';

export const START = Date.parse('2026-12-24T08:00:00.000Z');
export const SHOP = tenantScope('demo-shop');
export const HOTEL = tenantScope('demo-hotel');
export const STAFF: ActorRef = { kind: 'staff', id: 'mona.salem@demo-shop.example' };
export const ADDRESS = 'https://93.184.215.14/events';
export const settingsOf = (tenant: string): JsonObject => ({ url: ADDRESS, credentialRef: `env:${tenant}_SIEM`, scheme: 'Bearer' });

export interface Got {
  readonly url: string;
  readonly authorization: string;
  readonly contentType: string;
  readonly events: readonly any[];
}
export interface Bench {
  readonly clock: ManualClock;
  readonly store: StoreAdapter;
  readonly trust: Trust;
  /** What the receivers took. */
  readonly got: Got[];
  readonly environment: Record<string, string | undefined>;
  readonly logged: string[];
  /** What a receiver does with a request before it answers 200. */
  answer: (request: TransportRequest, got: Got) => Promise<Partial<TransportReply> | void> | Partial<TransportReply> | void;
  /** One more process on the same store. */
  node(name: string, storage?: StoragePort): SecurityExport;
  /** A record in a tenant's ledger. */
  add(scope: TenantScope, type: string, data?: JsonObject, more?: { readonly actor?: ActorRef; readonly subject?: string }): Promise<number>;
  /** The numbers of the records that arrived, in order, repeated ones included. */
  numbers(): number[];
}

export function bench(store: (clock: ManualClock) => StoreAdapter = (clock) => new MemoryStore({ clock })): Bench {
  const clock = createManualClock(START);
  const opened = store(clock);
  const trust = createTrust({ storage: opened.storage, signer: createLocalSigner([cryptoRegistry.generateSigningKeyPair('ed25519', { kid: 'ledger-2026' }).privateKey]), clock });
  const environment: Record<string, string | undefined> = { 'demo-shop_SIEM': 'shop-secret', 'demo-hotel_SIEM': 'hotel-secret' };
  const got: Got[] = [];
  const logged: string[] = [];
  const outbound = createOutbound({
    async transport(request) {
      const one: Got = { url: request.url, authorization: String(request.headers['authorization']), contentType: String(request.headers['content-type']), events: String(request.body).split('\n').filter((line) => line !== '').map((line) => JSON.parse(line) as unknown) };
      const reply = (await made.answer(request, one)) ?? {};
      if ((reply.status ?? 200) < 300) got.push(one);
      return { status: 200, headers: {}, body: new Uint8Array(), ...reply };
    },
  });
  const made: Bench = {
    clock, store: opened, trust, got, environment, logged, answer: () => undefined,
    node: (name, storage = opened.storage) => createSecurityExport({ storage, ledger: trust.ledger, outbound, secrets: createSecrets({ adapters: [envSecrets(environment)], tenantPrefixes: { env: '{tenant}_' }, clock }), clock, crypto: cryptoRegistry, node: name, log: (_level, event) => void logged.push(event) }),
    add: async (scope, type, data = {}, { actor = STAFF, subject = 'key:k-1' } = {}) => (await trust.ledger.append(scope, { type, actor, subject, data, occurredAt: new Date(clock.now()).toISOString() })).sequence,
    numbers: () => got.flatMap(({ events }) => events.map((event) => event.metadata.sequence as number)),
  };
  return made;
}
export const by = { actor: STAFF, changeId: 'change-1' };
