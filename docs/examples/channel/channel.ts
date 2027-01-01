/**
 * A channel for a service that does not exist: "notes", short text messages with a name or a number
 * as the sender and nothing to press. This file is the translation, and it decides nothing. The
 * guide is docs/guides/write-a-channel.md.
 */
import { choicesOf } from '@ameen/channels';
import { ErrorCodes, PlatformError, cryptoRegistry, tenantIdOf, type ChannelAdapter, type Principal, type TenantScope, type TurnInput, type TurnRequest, type TurnResponse } from '@ameen/kernel';

export const NOTES = 'notes';

export interface NoteIn {
  /** The provider's id of the note. It sends the same one again until it has an answer. */
  readonly id: string;
  readonly sessionId: string;
  /** What the platform calls the sender: see `lineId`. Never the number. */
  readonly line: string;
  readonly input: TurnInput;
  readonly locale: string;
  readonly receivedAt: string;
}
export interface Choice {
  readonly label: string;
  readonly input: TurnInput;
}
export interface NoteOut {
  readonly text: string;
  /** What the numbers under the text stand for. */
  readonly choices: readonly Choice[];
}
export type NotesChannel = ChannelAdapter<NoteIn, NoteOut>;

/** The lines of a card that the text does not say already. */
function beside(said: string, card: string, choices: readonly Choice[]): string[] {
  const known = new Set([...said.split('\n'), ...choices.map(({ label }) => label)].map((line) => line.trim()));
  return card.split('\n').filter((line) => line.trim() !== '' && !known.has(line.trim()) && !known.has(line.replace(/^\d+\.\s*/, '').trim()));
}
/** Choices for somebody who cannot press anything. */
export const numbered = (choices: readonly Choice[]): string => choices.map(({ label }, index) => `${String(index + 1)} ${label}`).join('\n');
export const paragraphs = (...parts: readonly string[]): string => parts.filter((part) => part.trim() !== '').join('\n\n');

export const notesChannel: NotesChannel = Object.freeze({
  kind: NOTES,
  capabilities: Object.freeze({ streaming: false, richUi: false, maxTextLength: 4000 }),
  async toTurn(scope: TenantScope, { id, sessionId, line, input, locale, receivedAt }: NoteIn, principal: Principal): Promise<TurnRequest> {
    const tenantId = tenantIdOf(scope);
    if (principal.tenantId !== tenantId) throw new PlatformError(ErrorCodes.TENANT_SCOPE_VIOLATION, 'notes: the caller belongs to another tenant');
    if (principal.kind !== 'customer') throw new PlatformError(ErrorCodes.FORBIDDEN, 'notes: only customers write here');
    return {
      tenantId, sessionId, principal, locale, input, receivedAt,
      // One note is one turn, however often it comes.
      idempotencyKey: `${NOTES}:${cryptoRegistry.hash('sha-256', id).value}`,
      customer: { id: principal.id, authLevel: principal.authLevel },
      channel: { kind: NOTES, address: line },
    };
  },
  fromResponse(scope: TenantScope, response: TurnResponse): NoteOut {
    if (response.tenantId !== tenantIdOf(scope)) throw new PlatformError(ErrorCodes.TENANT_SCOPE_VIOLATION, 'notes: the answer belongs to another tenant');
    const { ui, confirmation, locale, disclosure, handoff } = response;
    const choices: Choice[] = choicesOf(ui, confirmation, locale);
    let { text } = response;
    for (const card of [...ui, ...(confirmation ? [confirmation.summary] : [])]) text = [text, ...beside(text, card.fallbackText, choices)].filter((line) => line !== '').join('\n');
    const people = (handoff?.messages ?? []).map((one) => `${one.name}:\n${one.text}`);
    // The notice stands first, and the numbers last.
    return { choices, text: paragraphs(disclosure?.show === true ? disclosure.text : '', ...people, text, handoff?.signIn ?? '', numbered(choices)) };
  },
});
