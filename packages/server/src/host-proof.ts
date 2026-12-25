/** Looks into the DNS for the record that shows a host name to be a tenant's own (0058). */
import { Resolver } from 'node:dns/promises';
import type { HostProof } from '@ameen/identity';
import { errorFields, type Log } from './log.js';

/** The texts of the TXT records of a name. */
export type TxtResolver = (name: string) => Promise<readonly string[]>;

export function createTxtResolver(): TxtResolver {
  const resolver = new Resolver({ timeout: 3000, tries: 2 });
  return async (name) => (await resolver.resolveTxt(name)).map((parts) => parts.join(''));
}

/** A name that cannot be looked up is not proven. */
export function createHostProof(resolve: TxtResolver, log: Log): HostProof {
  return async (record, expected) => {
    try {
      return (await resolve(record)).includes(expected);
    } catch (error) {
      log('info', 'host.proof.unreadable', { record, ...errorFields(error) });
      return false;
    }
  };
}
