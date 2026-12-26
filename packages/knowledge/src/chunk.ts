/**
 * Cuts a document into passages. A passage is what is found, quoted and cited, so it is never
 * longer than what is quoted: 600 characters. It ends with a sentence where it can, and it knows
 * the headings it stands under.
 */
import { refusal } from './common.js';
import type { Block } from './extract/blocks.js';

export const MAX_PASSAGE = 600;
/** Short texts under one heading are put together up to this length. */
const TARGET = 450;

export interface Passage {
  /** The headings it stands under, outermost first. */
  readonly heading: string;
  readonly text: string;
}

const cutAt = (text: string, most: number): string[] => {
  const pieces: string[] = [];
  let rest = text;
  while (rest.length > most) {
    const space = rest.lastIndexOf(' ', most);
    // Never between the two halves of one character.
    const end = space > most / 2 ? space : /[\ud800-\udbff]/.test(rest[most - 1] as string) ? most - 1 : most;
    pieces.push(rest.slice(0, end).trim());
    rest = rest.slice(end).trim();
  }
  return rest === '' ? pieces : [...pieces, rest];
};

/** The sentences of a text: ends at `.`, `!`, `?`, `؟` or `۔` with a space behind it, not within a figure or a short form. */
export function sentencesOf(text: string): string[] {
  return text.split(/(?<=[.!?؟۔…])(?<!\b(?:e\.g|i\.e|etc|no|mr|mrs|dr|st|vs|approx)\.)\s+/iu).filter((part) => part !== '');
}

function piecesOf(text: string): string[] {
  if (text.length <= MAX_PASSAGE) return [text];
  const pieces: string[] = [];
  let current = '';
  for (const sentence of sentencesOf(text).flatMap((one) => cutAt(one, MAX_PASSAGE))) {
    if (current !== '' && current.length + 1 + sentence.length > MAX_PASSAGE) {
      pieces.push(current);
      current = '';
    }
    current = current === '' ? sentence : `${current} ${sentence}`;
  }
  return current === '' ? pieces : [...pieces, current];
}

export function passagesOf(blocks: readonly Block[], most: number): Passage[] {
  const passages: Passage[] = [];
  const path: (string | undefined)[] = [];
  let current = '';
  const heading = (): string => path.filter((part) => part !== undefined).join(' › ').slice(0, 300);
  const flush = (): void => {
    if (current !== '') passages.push({ heading: heading(), text: current });
    current = '';
    if (passages.length > most) throw refusal('too_many_passages', `the document gives more than ${most} passages`);
  };
  for (const { level, text } of blocks) {
    if (level !== undefined) {
      flush();
      path.length = level;
      path[level - 1] = text.slice(0, 120);
      continue;
    }
    for (const piece of piecesOf(text)) {
      if (current !== '' && current.length + 1 + piece.length > TARGET) flush();
      // A text that ends without a sign is a sentence of its own all the same.
      current = current === '' ? piece : `${/[.!?؟۔…:;]$/.test(current) ? current : `${current}.`} ${piece}`;
    }
  }
  flush();
  return passages;
}
