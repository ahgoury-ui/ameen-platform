/** Why a system could not be looked at, for the person who connects it: one word of the gateway's own, never what the system, the network or a secret store said. */
import { ErrorCodes, isPlatformError } from '@ameen/kernel';
import { invalid } from '../input.js';

/** Together, so that nobody learns from the answer which names and addresses there are behind the platform. */
const ADDRESS: ReadonlySet<string> = new Set(['address_refused', 'audience_not_served', 'connection_failed', 'destination_not_checked', 'host_invalid', 'host_refused', 'host_unresolved', 'network_failure', 'no_outbound', 'plain_transport_refused', 'redirect_refused', 'url_refused']);

export async function explained<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (error) {
    const reason = isPlatformError(error) ? (error.details as { readonly reason?: unknown } | undefined)?.reason : undefined;
    if (typeof reason !== 'string' || !isPlatformError(error) || error.code === ErrorCodes.INTERNAL) throw error;
    throw invalid(`the system could not be looked at: ${ADDRESS.has(reason) ? 'address_not_reachable' : reason}`);
  }
}
