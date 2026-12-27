/**
 * Decides what of a line is told and what is only shown as unread (decision 0085). Two readers of
 * different making look at every line. A figure is taken only where both read exactly the same,
 * both with certainty, and where no other figure stands right beside it, because then it may be one
 * half of a longer one. A mark right before it is a part of it (.63 is not 63): only a minus and a
 * currency are told with it, with any other mark it is unread. What a reader says of its own
 * certainty is not enough: they are at times very sure of a figure that is not there. Even so a person has to confirm every figure, since a
 * stamp can cover a digit for both.
 */
import type { Sign } from './signs.js';

/** The lower of the two certainties. Measured, see decision 0085. */
export const FIGURE_CERTAINTY = 80;
/** Of words with less than this, more than one in twenty was wrong. */
export const WORD_CERTAINTY = 70;
/** From the last digit of one figure to the first of the next, in heights of the line. */
const BESIDE = 0.75;
/** How far apart two readers may see the same figure, in heights of the line. */
const SAME_PLACE = 0.5;

export interface Part {
  readonly kind: 'word' | 'figure' | 'unread';
  /** Nothing for what is unread: a guess would be believed. */
  readonly text: string;
  readonly certainty: number;
  /** Whether a figure may stand where nothing certain was read. */
  readonly figure: boolean;
  readonly from: number;
  readonly to: number;
}
export interface LineSeen {
  readonly height: number;
  readonly y: number;
  readonly from: number;
  readonly to: number;
  /** What the reader of Latin signs saw, which knows no Arabic, and what the one of Arabic saw, which knows both. */
  readonly latin: readonly Sign[];
  readonly arabic: readonly Sign[];
  /** Whether there is a mark in the picture right before a figure that begins here, and not both told of it. */
  readonly hasMarkBefore?: (x: number, y: number) => boolean;
}
export interface LineRead {
  readonly rightToLeft: boolean;
  /** In the order they are read. */
  readonly parts: readonly Part[];
}

const ARABIC = /[\p{Script=Arabic}&&[\p{L}\p{M}]]/v;
/** Whatever stands for a number, in any writing: ½ and Ⅷ as well as 5. */
export const NUMBER = /\p{N}/u;
const FOREIGN_DIGIT = /[\p{Nd}--[0-9]]/v;
/** What a figure may consist of, its currency and unit in Latin letters included. Of marks only a minus and a currency may stand before it. */
export const FIGURE = /^[-−$€£¥]*[A-Za-z$€£¥]*[-−]?\d[\dA-Za-z.,:/%‰°²³$€£¥+\-–−=()]*$/u;
/** Marks after a figure that belong to the sentence. */
const BEHIND = /[.,:;!?'"“”«»()[\]،؛؟•·*|_]+$/u;
/** Marks and nothing else: seen apart from a figure they may still belong to it. */
const MARKS = /^[\p{P}\p{S}]+$/u;

interface Run {
  readonly text: string;
  /** Of a figure: with the marks behind it, as it was seen. */
  readonly whole: string;
  readonly certainty: number;
  readonly from: number;
  readonly to: number;
  readonly digits: boolean;
  readonly arabic: boolean;
  readonly line: number;
  readonly y: number;
}

/** What stands together, cut where Arabic letters begin or end. The marks behind a figure are not told with it, but count when two readers are compared, and so does their certainty. */
function runsOf(signs: readonly Sign[], line: number): readonly Run[] {
  const runs: Run[] = [];
  let open: Sign[] = [];
  const close = (): void => {
    if (open.length === 0) return;
    const whole = open.map(({ sign }) => sign).join('');
    const digits = NUMBER.test(whole);
    const text = digits ? whole.replace(BEHIND, '') : whole;
    const own = digits && whole.length === open.length ? open.slice(0, text.length) : open;
    runs.push({ text, whole, certainty: Math.min(...open.map(({ certainty }) => certainty)), from: (own[0] as Sign).x, to: (own.at(-1) as Sign).x, digits, arabic: ARABIC.test(whole), line, y: own.reduce((sum, { y }) => sum + y, 0) / own.length });
    open = [];
  };
  for (const sign of signs) {
    const last = open.at(-1);
    if (/^\s*$/u.test(sign.sign)) close();
    else {
      if (last && ARABIC.test(last.sign) !== ARABIC.test(sign.sign)) close();
      open.push(sign);
    }
  }
  close();
  return runs;
}

const meets = (one: Run, other: Run, within: number): boolean => Math.min(one.to, other.to) - Math.max(one.from, other.from) >= -within;
const swapped = (text: string): string => [...text].reverse().join('');

/** Whether the figures of a page are digits of Arabic writing: then no figure of it is taken, since one of the readers takes such digits for others. */
const foreignPage = (runs: readonly Run[]): boolean => {
  const figures = runs.filter(({ digits }) => digits);
  return figures.filter(({ text }) => FOREIGN_DIGIT.test(text)).length * 4 > figures.length;
};

/** From right to left, but Latin words that stand together, and figures between them, keep their own order. */
function inOrder(parts: readonly (Part & { readonly latin: boolean })[], rightToLeft: boolean): readonly Part[] {
  const sorted = [...parts].sort((a, b) => a.from - b.from);
  const bare = ({ latin: _latin, ...part }: Part & { readonly latin: boolean }): Part => part;
  if (!rightToLeft) return sorted.map(bare);
  const groups: (Part & { readonly latin: boolean })[][] = [];
  for (let at = 0; at < sorted.length; ) {
    let end = at;
    if (sorted[at]?.latin) for (let next = at + 1; next < sorted.length && (sorted[next]?.latin || sorted[next]?.kind === 'figure'); next += 1) if (sorted[next]?.latin) end = next;
    groups.push(sorted.slice(at, end + 1));
    at = end + 1;
  }
  return groups.reverse().flat().map(bare);
}

/** Every line of a page. `arabic`: whether Arabic was switched on; else its lines are unread as a whole. */
export function judge(lines: readonly LineSeen[], arabic: boolean): readonly LineRead[] {
  const seen = lines.map(({ latin, arabic: other }, line) => ({ latin: runsOf(latin, line), arabic: runsOf(other, line) }));
  const foreign = foreignPage(seen.flatMap((one) => one.arabic));
  const all = seen.flatMap((one) => [...one.latin, ...one.arabic]);
  const figures = all.filter(({ digits }) => digits);
  const marks = all.filter(({ whole }) => MARKS.test(whole));
  /** Whether one ends right where the other begins, on this line or on a piece of it that was found apart. */
  const leads = (one: Run, other: Run, height: number): boolean => Math.abs(other.y - one.y) < 0.4 * height && other.from > one.to && other.from - one.to < BESIDE * height;
  /** With no other figure on either side, and no mark before it that stands a little apart: a point or a minus would be lost. */
  const alone = (run: Run, height: number): boolean => !figures.some((other) => leads(run, other, height) || leads(other, run, height)) && !marks.some((mark) => leads(mark, run, height));
  return lines.map(({ height, from, to, hasMarkBefore }, at) => {
    const { latin, arabic: other } = seen[at] as { latin: readonly Run[]; arabic: readonly Run[] };
    const rightToLeft = other.some((run) => run.arabic) || other.some(({ text }) => FOREIGN_DIGIT.test(text));
    const unread = (run: Pick<Run, 'from' | 'to' | 'certainty'>, figure: boolean): Part & { latin: boolean } => ({ kind: 'unread', text: '', certainty: run.certainty, figure, from: run.from, to: run.to, latin: false });
    if (rightToLeft && !arabic) return { rightToLeft, parts: [{ kind: 'unread', text: '', certainty: 0, figure: true, from, to }] };
    // The words are taken from the reader that knows the writing of the line.
    const [first, second] = rightToLeft ? [other, latin] : [latin, other];
    const parts: (Part & { latin: boolean })[] = first.map((run) => {
      const there = second.filter((one) => one.digits && meets(run, one, SAME_PLACE * height));
      if (run.digits) {
        const [same] = there;
        const certainty = Math.min(run.certainty, same?.certainty ?? 0);
        const taken = same !== undefined && there.length === 1 && same.whole === run.whole && certainty >= FIGURE_CERTAINTY && FIGURE.test(run.text) && !foreign && alone(run, height) && alone(same, height) && !hasMarkBefore?.(run.from, run.y);
        return taken ? { kind: 'figure', text: run.text, certainty, figure: true, from: run.from, to: run.to, latin: false } : unread(run, true);
      }
      // Where the other one is sure of a digit, a word may be a figure.
      if (there.some((one) => one.certainty >= FIGURE_CERTAINTY && Math.min(run.to, one.to) - Math.max(run.from, one.from) >= 0)) return unread(run, true);
      if (run.certainty < WORD_CERTAINTY) return unread(run, false);
      return { kind: 'word', text: run.arabic ? swapped(run.text) : run.text, certainty: run.certainty, figure: false, from: run.from, to: run.to, latin: /\p{Script=Latin}/u.test(run.text) };
    });
    // A figure only one of them saw, where the other one saw nothing at all.
    for (const run of second) if (run.digits && !first.some((one) => meets(run, one, 0))) parts.push(unread(run, true));
    return { rightToLeft, parts: inOrder(parts, rightToLeft) };
  });
}
