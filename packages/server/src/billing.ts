/**
 * The way out for invoices that needs nobody: each lies ready as a document, and a person takes it
 * and says afterwards what became of it. Another one is given to the server in its place. No
 * company that takes payments has one here; decision 0127 says why, and what such a one must hold.
 */
import type { BillingInvoice, BillingPort, BillingState, PlatformScope } from '@ameen/kernel';

export function createDocumentBilling(): BillingPort {
  return Object.freeze({
    name: 'document',
    sends: false,
    send: async (_scope: PlatformScope, _invoice: BillingInvoice): Promise<BillingState> => 'ready',
    // It keeps nothing: what became of an invoice is what a person said, and that is kept with it.
    lookUp: async (_scope: PlatformScope, _id: string): Promise<BillingState> => 'not_known',
  });
}
