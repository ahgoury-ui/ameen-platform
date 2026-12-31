/**
 * What is looked for in the words of a member of staff before they go to a customer. Two things
 * never do; personal data the case does not have stops them once, until they say that it belongs
 * there. These are forms: that a sentence is about somebody else only its writer can know.
 */
import { detectPersonalData } from '@ameen/model-gateway';
import { guardInput } from '../guards.js';
import { UNSEEN } from '../intake.js';
import { foldDigits } from '../text.js';
import type { CaseState } from './types.js';

export interface Checked {
  /** Something that is refused, whoever says so. */
  readonly refused?: 'card_number' | 'secret';
  /** Kinds of personal data in it that nothing in the case has. */
  readonly unknown: readonly string[];
}

/** A number or an address without the signs it is written with, so that the same one is found again. */
const plain = (value: string): string => foldDigits(value.normalize('NFKC')).toLowerCase().replace(/[^\p{L}\p{N}@]/gu, '');

/** Whether it has a whole card number or something of the form of a secret in it. Neither is kept, in a note as little as in a message. */
export function holdsSecret(text: string): 'card_number' | 'secret' | undefined {
  const { removedCards, removedSecrets } = guardInput(text.replace(UNSEEN, ''));
  return removedCards > 0 ? 'card_number' : removedSecrets > 0 ? 'secret' : undefined;
}

export function checkWords(text: string, state: Pick<CaseState, 'lines' | 'opening'>): Checked {
  const refused = holdsSecret(text);
  if (refused) return { refused, unknown: [] };
  // Only what the customer and the assistant said counts as known: a slip of one message is none of the next.
  const known = [state.opening.customerId ?? '', ...state.lines.filter(({ from }) => from !== 'staff').map((line) => line.text)].map(plain);
  const found = detectPersonalData(text).filter(({ start, end }) => !known.some((one) => one.includes(plain(text.slice(start, end)))));
  return { unknown: [...new Set(found.map(({ kind }) => kind.toLowerCase()))] };
}
