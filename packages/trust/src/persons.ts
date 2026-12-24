/**
 * How trust names a person on the ledger. A ledger cannot erase a single record, so the entries
 * trust writes itself never carry a customer's identifier: they carry a digest of it, bound to the
 * tenant. That is a pseudonym, not anonymity: whoever holds the identifier can compute the digest.
 */
import type { ActorRef, CryptoRegistry, Digest } from '@ameen/kernel';

export function subjectDigest(crypto: CryptoRegistry, tenantId: string, subjectId: string): Digest {
  return crypto.hash('sha-256', `ameen.subject-v1\n${tenantId}\n${subjectId}`);
}

/** The digest as an actor id. */
export function pseudonymOf(crypto: CryptoRegistry, tenantId: string, subjectId: string): string {
  const { alg, value } = subjectDigest(crypto, tenantId, subjectId);
  return `subject:${alg}:${value}`;
}

/** The actor as trust records it: a customer, acting or acted for, is named by pseudonym. Everyone else is named as given. */
export function recordedActor(crypto: CryptoRegistry, tenantId: string, actor: ActorRef): ActorRef {
  const named = (ref: { kind: ActorRef['kind']; id: string }): { kind: ActorRef['kind']; id: string } =>
    ref.kind === 'customer' ? { kind: ref.kind, id: pseudonymOf(crypto, tenantId, ref.id) } : { kind: ref.kind, id: ref.id };
  return actor.onBehalfOf ? { ...named(actor), onBehalfOf: named(actor.onBehalfOf) } : named(actor);
}
