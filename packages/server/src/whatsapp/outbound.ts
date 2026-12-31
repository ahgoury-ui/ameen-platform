/**
 * What a person writes to a customer who is on WhatsApp. It goes out when it is written, under its
 * own name, so that it arrives once however often it is asked for. Not while the sign-in it was
 * written for has ended, and not when the provider takes no answer any more: that is said to
 * staff, and it waits until the customer writes again. Decisions 0123 and 0124.
 */
import { WHATSAPP, withLink, words } from '@ameen/channels';
import { ErrorCodes, PlatformError, type AuthLevel, type ErasurePort, type OutboundPort, type OutboundTarget, type TenantScope } from '@ameen/kernel';
import type { Inbox } from './inbox.js';
import { isLine, signedInNow, type People, type Person } from './people.js';
import { isOpen, refOf, type Sending } from './sender.js';
import { unlessErased } from './personal.js';
import type { SettingsStore } from './settings.js';
import type { Signing } from './signing.js';
import { personMessages } from './talk.js';

export interface OutboundDeps {
  readonly settings: Pick<SettingsStore, 'current'>;
  readonly people: People;
  readonly sender: Sending;
  readonly signing: Pick<Signing, 'offer'>;
  readonly inbox: Pick<Inbox, 'forget'>;
  readonly erasures: ErasurePort;
  readonly linkTo: (scope: TenantScope, person: Person) => Promise<((code: string) => string) | undefined>;
  readonly digest: (id: string) => string;
  readonly now: () => number;
}

const final = (reason: string): PlatformError => new PlatformError(ErrorCodes.FORBIDDEN, `whatsapp: a message was not sent: ${reason}`, { details: { final: true, reason } });
const WAITS_KEPT = 20;

export function createOutboundPort({ settings, people, sender, inbox, erasures, signing, linkTo, digest, now }: OutboundDeps): OutboundPort {
  const lineOf = ({ channel }: Pick<OutboundTarget, 'channel'>): string => {
    if (!isLine(channel.address)) throw final('no_address');
    return channel.address;
  };
  /** The level at which this customer is known on the line now. Somebody else may have signed in there since. */
  const levelOf = (line: string, person: Person | undefined, customerId: string | undefined): AuthLevel => {
    const signedIn = signedInNow(person, now());
    // It is the same telephone, whoever signed in on it.
    if (customerId === line) return 'identified';
    return signedIn?.customerId === customerId ? (signedIn as { level: AuthLevel }).level : 'anonymous';
  };
  return Object.freeze({
    canSend: (_scope: TenantScope, { kind, address }: OutboundTarget['channel']) => kind === WHATSAPP && isLine(address),
    level: async (scope: TenantScope, to: OutboundTarget) => levelOf(lineOf(to), await people.get(scope, lineOf(to)), to.customerId),
    async send(scope, to, message) {
      const line = lineOf(to);
      await unlessErased(erasures, { people, inbox, sender }, scope, line, to.customerId, async () => {
        const [set, person] = [await settings.current(scope), await people.get(scope, line)];
        if (!set) throw final('off');
        if (!person || !isOpen(person.at, now())) throw final('window_closed');
        if (message.from === 'person' && levelOf(line, person, to.customerId) === 'anonymous') throw final('signed_out');
        for (const [index, part] of personMessages(message).entries()) {
          const went = await sender.send(scope, set, { line, ref: refOf(line, `m.${digest(message.id)}.${index}`), to: person.to, wroteAt: person.at, message: part });
          if (went.how === 'never') throw final(went.why);
          if (went.how === 'unknown') throw final('not_known');
          if (went.how === 'waits') throw new PlatformError(ErrorCodes.UNAVAILABLE, 'whatsapp: the provider takes nothing at the moment', { details: { reason: 'refused' } });
        }
      });
    },
    async waits(scope, to, messageId) {
      const line = lineOf(to);
      const set = await settings.current(scope);
      const name = digest(messageId);
      await unlessErased(erasures, { people, inbox, sender }, scope, line, to.customerId, async () => {
        let person = await people.get(scope, line);
        if (!set || !person || !isOpen(person.at, now()) || person.waits?.includes(name) === true) return;
        person = await people.change(scope, line, (old) => ({ ...old, waits: [...(old.waits ?? []), name].slice(-WAITS_KEPT) }));
        const address = person && (await linkTo(scope, person));
        const code = address && (await signing.offer(scope, line));
        if (!person || !address || code === undefined) return;
        const messages = withLink([words('waits', person.locale), words('signInOffer', person.locale)].join('\n\n'), words('signIn', person.locale), address(code));
        for (const [index, message] of messages.entries()) await sender.send(scope, set, { line, ref: refOf(line, `w.${name}.${index}`), to: person.to, wroteAt: person.at, message });
      });
    },
  } satisfies OutboundPort);
}
