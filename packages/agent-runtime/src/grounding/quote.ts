/**
 * What a customer is told of a document: the whole passage as it stands, with the title and the
 * headings above it, as what that document says and not as the answer to the question. Nothing in
 * it is chosen, shortened or worded, by a model or otherwise, so no exception, condition or
 * heading that belongs to a sentence can be missing. Where the document goes on, that is said.
 * Decision 0077.
 */
import type { Locale } from '@ameen/kernel';
import { say } from '../messages.js';

export interface Quoted {
  /** The title of the document. */
  readonly title: string;
  /** The headings the passage stands under, outermost first, as `Gold card › Fees`. */
  readonly heading?: string;
  readonly text: string;
  /** The document says more than this under the same headings. */
  readonly more?: boolean;
}

/** The headings that say more than the title, which is told before them. */
function headingOf(title: string, heading: string): string {
  const path = heading.split(' › ').filter((part) => part.trim() !== '');
  const same = path[0]?.trim().toLowerCase() === title.trim().toLowerCase();
  return (same ? path.slice(1) : path).join(' › ');
}

export function quoteOf({ title, heading = '', text, more = false }: Quoted, locale: Locale): string {
  const above = headingOf(title, heading);
  return [
    say('documentSays', locale, { title }),
    ...(above === '' ? [] : [`${above}:`]),
    text.trim(),
    ...(more ? [say('documentGoesOn', locale)] : []),
    say('notAnswered', locale),
  ].join('\n');
}
