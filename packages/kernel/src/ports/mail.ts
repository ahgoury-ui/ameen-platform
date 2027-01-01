/** Whatever brings a letter to an address. Every word of a letter is the platform's own: nothing a visitor wrote is in one but the address it goes to. Decision 0128. */

import type { PlatformScope } from '../tenant/scope.js';

export interface Mail {
  /** The same for the same letter, however often it is sent. */
  readonly id: string;
  /** One address, checked. It is personal data, and in no error and no log. */
  readonly to: string;
  readonly subject: string;
  /** Plain text. */
  readonly text: string;
}

export interface MailPort {
  readonly name: string;
  /** Resolves when the letter was taken over, and rejects when it was not or nobody knows: it may then be sent again and come twice. */
  send(scope: PlatformScope, mail: Mail): Promise<void>;
}
