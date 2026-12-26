/**
 * Reading the addresses a tenant named as sources of its knowledge, now and at every refresh. The
 * address is the tenant's to name, so the request goes through the outbound guard for that tenant:
 * the name is resolved again each time, a private address is refused unless the operator listed it,
 * a redirect is refused, and size and time are bounded. Nothing of the tenant goes along, and no
 * address that a page names is ever asked.
 */
import type { Outbound } from '@ameen/action-gateway';
import { ErrorCodes, PlatformError, isPlatformError } from '@ameen/kernel';
import type { KnowledgeFetcher } from '@ameen/knowledge';

const ACCEPT = 'text/html, application/xhtml+xml, text/markdown, text/plain;q=0.9, application/json;q=0.8, text/csv;q=0.8';
/** What staff can mend by themselves. Everything else is one word, so that nobody learns from a source which names and addresses there are behind the platform. */
const TOLD: ReadonlySet<string> = new Set(['redirect_refused', 'response_too_large', 'plain_transport_refused']);

export function createKnowledgeFetcher(outbound: Pick<Outbound, 'check' | 'send'>): KnowledgeFetcher {
  return async (scope, url, { maxBytes, timeoutMs }) => {
    try {
      const pinned = await outbound.check(scope.tenantId, url);
      const { status, headers, body } = await outbound.send(pinned, { method: 'GET', headers: { accept: ACCEPT, 'user-agent': 'knowledge-reader/1.0' }, maxResponseBytes: maxBytes, timeoutMs });
      return { status, contentType: headers['content-type'] ?? '', body };
    } catch (error) {
      const reason = isPlatformError(error) ? (error.details as { readonly reason?: unknown } | undefined)?.reason : undefined;
      throw new PlatformError(ErrorCodes.UNAVAILABLE, 'knowledge: the address could not be read', { cause: error, details: { reason: typeof reason === 'string' && TOLD.has(reason) ? reason : 'address_not_reachable' } });
    }
  };
}
