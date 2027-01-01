/** Whatever sends invoices and takes money. It is given closed counts as lines and says what became of them; it never sees a customer of a tenant, and nothing here has a place for a card. Decision 0127. */

import type { PlatformScope } from '../tenant/scope.js';

export interface BillingCustomer {
  /** The tenant, by the id it has here. */
  readonly key: string;
  readonly name: string;
  /** Under what that system knows it already: a reference somebody typed in. Never a number of a card. */
  readonly account?: string;
}

export interface BillingLine {
  /** `fee`, or a measure of the plan. */
  readonly what: string;
  readonly used: number;
  readonly included: number;
  /** How many are charged. */
  readonly above: number;
  /** Exact decimal text. */
  readonly price: string;
  readonly amount: string;
}

export interface BillingInvoice {
  /** The same for the same tenant and period, however often it is made. */
  readonly id: string;
  readonly customer: BillingCustomer;
  /** A calendar month in UTC, such as `2027-01`. */
  readonly period: string;
  readonly currency: string;
  readonly lines: readonly BillingLine[];
  /** Exact, not rounded, and without tax. */
  readonly total: string;
}

/**
 * `ready`: it lies here for somebody to take and send. `accepted`: the system has it, and it is not
 * paid. `refused`: it will not be paid as it is. `not_known`: nobody can say, and nothing may be
 * concluded from that.
 */
export type BillingState = 'ready' | 'accepted' | 'paid' | 'refused' | 'not_known';

export interface BillingPort {
  readonly name: string;
  /** Whether it sends anything. One that does not leaves the invoice for a person. */
  readonly sends: boolean;
  /**
   * Hands an invoice over. **Twice with the same id is once**: the second call changes nothing and
   * says how the first one stands. Rejects when it is not known whether it arrived.
   */
  send(scope: PlatformScope, invoice: BillingInvoice): Promise<BillingState>;
  /** How an invoice stands. `not_known` for one that never arrived. */
  lookUp(scope: PlatformScope, id: string): Promise<BillingState>;
}
