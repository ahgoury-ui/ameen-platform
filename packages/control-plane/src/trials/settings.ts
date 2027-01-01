/** What the operator decides about trials. Read and checked by the server, from the operator settings. */
import type { MailPort } from '@ameen/kernel';

export interface SignUpSettings {
  /** The packs somebody can choose from. */
  readonly packs: readonly string[];
  /** So long a trial lasts, and so long before its end the person is written to. */
  readonly days: number;
  readonly warnDays: number;
  /** The most trials at one time, and the most made on one day. */
  readonly atOnce: number;
  readonly perDay: number;
  /** The most letters with a link on one day: in all, for one network, and for one address. */
  readonly mailsPerDay: number;
  readonly perNetwork: number;
  readonly perAddress: number;
  /** Which models a trial may use and how much on a day. Without it, none. `offline`: there is no real one here, and nothing to limit. */
  readonly models?: { readonly routes: readonly string[]; readonly dailyTokens: number } | 'offline';
}

export interface SignUp {
  readonly settings: SignUpSettings;
  readonly mail: MailPort;
  /** The page somebody signs up on, and with a code the one that its letter opens. */
  url(code?: string): string;
}
