/**
 * Fixed texts: the engine's own sentences, texts of the tenant's signed packs, and lines the
 * runtime built itself. They are no evidence, and no word or figure of them is. An answer may hold
 * one of them whole, exactly as it stands, in one of two places: as a line of its own (or the rest
 * of a line that begins with sentences of the engine), or as the value of a sentence of the engine
 * ("Please confirm: {title}."). That stretch of the answer is
 * then not checked. Anywhere else a word or a figure of a fixed text is checked like every other,
 * against the evidence. Only the customer's verified name may stand anywhere, whole.
 */
import { ENGINE_TEXTS } from '../messages.js';
import { prepare } from './forms.js';

export interface FixedTexts {
  /** A text an answer may hold whole, as a line of its own or as the value of a sentence of the engine. With `anywhere`: wherever it stands whole; only a text without a figure is taken so. */
  add(text: string, anywhere?: 'anywhere'): void;
  /** How many texts were added, beside the engine's own sentences. */
  readonly size: number;
  /** A prepared answer with every fixed text that stands whole in it made blank. The ends of sentences and of lines stay. */
  without(prepared: string): string;
}

interface Whole {
  /** A group for each piece and, between two pieces, a group for the value that stands there. */
  readonly pattern: RegExp;
}

const BEFORE = String.raw`(?<![\p{L}\p{N}])`;
const AFTER = String.raw`(?![\p{L}\p{N}])`;
/** What may stand where a sentence of the engine takes a value: a count is digits; a title or a list is anything on the same line. It stays in the answer and is checked. */
const VALUE: Readonly<Record<string, string>> = { count: String.raw`\d{1,6}` };
/** Read as short as it can be and as long as it can be: a value may itself end in a full stop. */
const ANY_VALUE = [String.raw`[^\n]{0,400}?`, String.raw`[^\n]{0,400}`] as const;

const literal = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * One fixed text as a pattern: its pieces as they stand, in their order, on the edges of words,
 * in capitals or not. Only a sentence of the engine has places for values (`{title}`); any other
 * text is one piece, braces and all.
 */
function wholesOf(text: string, withValues: boolean): Whole[] {
  const parts = withValues ? prepare(text).split(/\{(\w+)\}/) : [prepare(text)];
  if (!parts.some((part, index) => index % 2 === 0 && /[\p{L}\p{N}]/u.test(part))) return [];
  const sourceWith = (any: string): string => parts.map((part, index) => `(${index % 2 === 0 ? literal(part) : (VALUE[part] ?? any)})`).join('');
  return [...new Set(ANY_VALUE.map(sourceWith))].map((source) => ({ pattern: new RegExp(`${BEFORE}${source}${AFTER}`, 'giu') }));
}

const ENGINE: readonly Whole[] = ENGINE_TEXTS.flatMap((text) => wholesOf(text, true));

/** Stands where a fixed line stood: a mark of punctuation, which says nothing. */
const HELD = '\u2022';
const key = (text: string): string => prepare(text).trim().toLowerCase();
/** What may stand before a line that is a fixed text: the mark of a list, or its number. */
const LINE = /^([ \t]*(?:(?:[-*\u2022]|\d{1,3}[.)])[ \t]+)?)(.*?)[ \t]*$/u;

/** Whether the value of a sentence of the engine is a fixed text, or a list of them. */
function isFixedValue(value: string, lines: ReadonlySet<string>): boolean {
  const said = value.trim().toLowerCase();
  if (lines.has(said)) return true;
  const items = said.split(/\s*[,\u060C]\s*/u);
  return items.length > 1 && items.every((item) => lines.has(item));
}

/** Marks the pieces of every match of a sentence of the engine, and each of its values that is a fixed text. Any other value stays, and is checked. */
function markSentences(text: string, whole: Whole, lines: ReadonlySet<string>, blank: boolean[]): void {
  for (const match of text.matchAll(whole.pattern)) {
    let at = match.index;
    match.slice(1).forEach((group, index) => {
      if (index % 2 === 0 || isFixedValue(group, lines)) blank.fill(true, at, at + group.length);
      at += group.length;
    });
  }
}

/** Marks every line that is a fixed text and nothing else, and every rest of a line that is one, after sentences of the engine that were marked. */
function markLines(text: string, lines: ReadonlySet<string>, blank: boolean[], held: boolean[]): void {
  let at = 0;
  for (const line of text.split('\n')) {
    let after = 0;
    while (after < line.length && (blank[at + after] === true || /\s/u.test(line[after] as string))) after += 1;
    for (const from of after > 0 && blank[at] === true ? [0, after] : [0]) {
      const [, lead = '', said = ''] = LINE.exec(line.slice(from)) ?? [];
      if (said === '' || !lines.has(said.toLowerCase())) continue;
      blank.fill(true, at + from + lead.length, at + from + lead.length + said.length);
      // Something is left where the line stood, so that a number before it is still read as what it is: the number of a line of a list.
      held[at + from + lead.length] = true;
    }
    at += line.length + 1;
  }
}

export function createFixedTexts(): FixedTexts {
  const lines = new Set<string>();
  const names = new Set<string>();
  let anywhere: Whole[] | undefined;
  return {
    add(text, where) {
      const said = key(text);
      if (said === '') return;
      lines.add(said);
      if (where !== 'anywhere' || /\p{N}/u.test(said) || names.has(text.trim())) return;
      names.add(text.trim());
      anywhere = undefined;
    },
    get size() {
      return lines.size;
    },
    without(prepared) {
      anywhere ??= [...names].flatMap((text) => wholesOf(text, false));
      const blank = new Array<boolean>(prepared.length).fill(false);
      const held = new Array<boolean>(prepared.length).fill(false);
      // Every text is looked for in the answer as it came, so that one text cannot break another.
      for (const whole of ENGINE) markSentences(prepared, whole, lines, blank);
      markLines(prepared, lines, blank, held);
      for (const whole of anywhere) markSentences(prepared, whole, lines, blank);
      // Without the flag `u` every unit of the text is one character here, so the places stay where they are.
      return prepared.replace(/[^.!?:\u061F\n]/g, (char, at: number) => (held[at] ? HELD : blank[at] ? ' ' : char));
    },
  };
}
