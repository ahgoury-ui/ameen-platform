/** What every reader of a format gives: headings and texts in their order, and what it left out. */
import { Pace, refusal } from '../common.js';
import { clean, oneLine } from '../text/clean.js';

export interface Block {
  /** 1 to 6 for a heading. */
  readonly level?: number;
  readonly text: string;
}

export interface Extracted {
  readonly title?: string;
  readonly blocks: readonly Block[];
  /** Parts a visitor of the page would not have seen: they are never used, and an approver is told. */
  readonly hiddenParts: number;
  /** Characters without a shape that were taken out. */
  readonly unseenCharacters: number;
}

/** Collects blocks within a limit. */
export class Collector {
  readonly blocks: Block[] = [];
  hiddenParts = 0;
  unseenCharacters = 0;
  title: string | undefined;
  #characters = 0;

  constructor(private readonly most: number, readonly pace: Pace) {}

  add(raw: string, level?: number): void {
    const { text, unseen } = clean(raw);
    this.unseenCharacters += unseen;
    const line = oneLine(text);
    if (line === '') return;
    this.#characters += line.length;
    if (this.#characters > this.most) throw refusal('too_large', `the document holds more than ${this.most} characters of text`);
    this.blocks.push(level === undefined ? { text: line } : { level, text: line });
  }

  done(): Extracted {
    const { blocks, hiddenParts, unseenCharacters, title } = this;
    if (!blocks.some(({ level }) => level === undefined)) throw refusal('no_text', 'the document holds no text that can be searched');
    return { blocks, hiddenParts, unseenCharacters, ...(title === undefined ? {} : { title }) };
  }
}
