/** Messages in the form the provider takes, and what its answer to one means. */
import type { JsonObject, JsonValue } from '@ameen/kernel';
import type { OutMessage } from './render.js';

/** Where a message goes: the number, or the provider's id of the person where that is all there is. */
export interface Address {
  readonly number?: string;
  readonly userId?: string;
}

function contentOf(message: OutMessage): JsonObject {
  switch (message.kind) {
    case 'text':
      return { type: 'text', text: { body: message.text, preview_url: false } };
    case 'buttons':
      return { type: 'interactive', interactive: { type: 'button', body: { text: message.text }, action: { buttons: message.buttons.map(({ id, title }): JsonValue => ({ type: 'reply', reply: { id, title } })) } } };
    case 'list':
      return { type: 'interactive', interactive: { type: 'list', body: { text: message.text }, action: { button: message.button, sections: [{ title: message.section, rows: message.rows.map((row): JsonValue => ({ ...row })) }] } } };
    case 'link':
      return { type: 'interactive', interactive: { type: 'cta_url', body: { text: message.text }, action: { name: 'cta_url', parameters: { display_text: message.label, url: message.url } } } };
  }
}

/** `ref` comes back with every status of the message: by it an answer that was lost is known after all. */
export function wireBody(to: Address, message: OutMessage, ref: string): JsonObject {
  const address: JsonObject = to.number !== undefined ? { to: to.number } : { recipient: to.userId ?? '' };
  return { messaging_product: 'whatsapp', recipient_type: 'individual', ...address, biz_opaque_callback_data: ref, ...contentOf(message) };
}

/**
 * `taken`: the provider has it. `refused`: it says itself that it did not send it; `again` when that
 * passes. `unknown`: nobody can tell from this answer.
 */
export type Outcome =
  | { readonly kind: 'taken'; readonly id: string }
  | { readonly kind: 'refused'; readonly code: number; readonly again: boolean }
  | { readonly kind: 'unknown' };

/** support/error-codes, looked up on 2026-12-31: too many at once, or a fault at their side that passes. */
const PASSING: readonly number[] = [2, 4, 80007, 130429, 131016, 131056, 131057, 133004];
/** `Something went wrong` and `API Unknown`: the provider does not say itself what became of the message. */
const VAGUE: readonly number[] = [1, 131000];
/** Re-engagement: more than 24 hours since the customer wrote. */
export const WINDOW_CLOSED = 131047;

export function outcomeOf(status: number, body: string): Outcome {
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {
    return { kind: 'unknown' };
  }
  const { messages, error } = (typeof value === 'object' && value !== null ? value : {}) as { readonly messages?: unknown; readonly error?: unknown };
  const id = Array.isArray(messages) ? (messages[0] as { readonly id?: unknown } | undefined)?.id : undefined;
  if (status >= 200 && status < 300) return typeof id === 'string' && id !== '' && id.length <= 512 ? { kind: 'taken', id } : { kind: 'unknown' };
  const code = typeof error === 'object' && error !== null ? (error as { readonly code?: unknown }).code : undefined;
  if (typeof code !== 'number' || VAGUE.includes(code)) return { kind: 'unknown' };
  return { kind: 'refused', code, again: PASSING.includes(code) };
}
