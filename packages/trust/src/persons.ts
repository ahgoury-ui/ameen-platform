/**
 * How trust names a person on the ledger. A ledger cannot erase a single record, so the entries
 * trust writes itself never carry a customer's identifier: they carry a digest of it. With the keys
 * of the tenant the digest is keyed: whoever holds a ledger and guesses a customer number cannot
 * check the guess, and with the tenant's key destroyed nobody can. Records from before that, and a
 * trust that is given no keys, name a person by a plain digest bound to the tenant, which whoever
 * holds the identifier can compute.
 */
import type { ActorRef, CryptoRegistry, Digest, TenantKeysPort, TenantScope } from '@ameen/kernel';
import { tenantIdOf } from '@ameen/kernel';

/** The purpose of the tenant's key that persons are named under. */
const PURPOSE = 'persons';

/** A digest that names a person: plain (`sha-256`) or keyed (`hmac-sha-256`). */
export interface PersonDigest {
  readonly alg: string;
  readonly value: string;
}

export interface PersonNames {
  /** How the person is named in what is written from now on. */
  digest(scope: TenantScope, subjectId: string): Promise<PersonDigest>;
  /** The actor as trust records it: a customer, acting or acted for, is named by pseudonym. Everyone else is named as given. */
  actor(scope: TenantScope, actor: ActorRef): Promise<ActorRef>;
  /** Every name the person has in records: the identifier, and the pseudonyms of now and of before. */
  known(scope: TenantScope, subjectId: string): Promise<{ readonly ids: readonly string[]; readonly digests: readonly PersonDigest[] }>;
}

const asActorId = ({ alg, value }: PersonDigest): string => `subject:${alg}:${value}`;

export function personNames(crypto: CryptoRegistry, keys?: Pick<TenantKeysPort, 'digest'>): PersonNames {
  const digest: PersonNames['digest'] = async (scope, subjectId) => {
    if (!keys) return subjectDigest(crypto, tenantIdOf(scope), subjectId);
    const [alg = '', value = ''] = (await keys.digest(scope, PURPOSE, `ameen.subject-v2\n${subjectId}`)).split(':');
    return { alg, value };
  };
  return {
    digest,
    async actor(scope, actor) {
      const named = async (ref: { kind: ActorRef['kind']; id: string }): Promise<{ kind: ActorRef['kind']; id: string }> =>
        ref.kind === 'customer' ? { kind: ref.kind, id: asActorId(await digest(scope, ref.id)) } : { kind: ref.kind, id: ref.id };
      return actor.onBehalfOf ? { ...(await named(actor)), onBehalfOf: await named(actor.onBehalfOf) } : named(actor);
    },
    async known(scope, subjectId) {
      const before = subjectDigest(crypto, tenantIdOf(scope), subjectId);
      const digests = keys ? [await digest(scope, subjectId), before] : [before];
      return { ids: [subjectId, ...digests.map(asActorId)], digests };
    },
  };
}

export function subjectDigest(crypto: CryptoRegistry, tenantId: string, subjectId: string): Digest {
  return crypto.hash('sha-256', `ameen.subject-v1\n${tenantId}\n${subjectId}`);
}

/** The digest as an actor id. */
export function pseudonymOf(crypto: CryptoRegistry, tenantId: string, subjectId: string): string {
  const { alg, value } = subjectDigest(crypto, tenantId, subjectId);
  return `subject:${alg}:${value}`;
}
