/**
 * Decides what of a line is told and what is only shown as unread (decision 0085). Two readers of
 * different making look at every line. A figure is taken only where both read exactly the same,
 * both with certainty, and where no other figure stands right beside it, because then it may be one
 * half of a longer one. What a reader says of its own certainty is not enough: they are at times
 * very sure of a figure that is not there. Even so a person has to confirm every figure, since a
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
}
export interface LineRead {
  readonly rightToLeft: boolean;
  /** In the order they are read. */
  readonly parts: readonly Part[];
}

const ARABIC = /[\p{Script=Arabic}&&[\p{L}\p{M}]]/v;
/** Digits of Arabic or any other writing. */
const DIGIT = /\p{Nd}/u;
const FOREIGN_DIGIT = /[\p{Nd}--[0-9]]/v;
/** What a figure may consist of, its currency and unit in Latin letters included. */
const FIGURE = /^[-+−–±<>=~#$€£¥(]*[A-Za-z$€£¥]*[-+−]?\d[\dA-Za-z.,:/%‰°²³$€£¥+\-–−=()]*$/u;
const EDGES = /^[.,:;!?'"“”«»()[\]،؛؟•·*|_]+|[.,:;!?'"“”«»()[\]،؛؟•·*|_]+$/gu;

interface Run {
  readonly text: string;
  readonly certainty: number;
  readonly from: number;
  readonly to: number;
  readonly digits: boolean;
  readonly arabic: boolean;
  readonly line: number;
  readonly y: number;
}

/** What stands together, cut where Arabic letters begin or end. Without the marks at its edges a figure is the same with and without a full stop. */
function runsOf(signs: readonly Sign[], line: number): readonly Run[] {
  const runs: Run[] = [];
  let open: Sign[] = [];
  const close = (): void => {
    if (open.length === 0) return;
    const whole = open.map(({ sign }) => sign).join('');
    const digits = DIGIT.test(whole);
    const left = digits ? whole.length - whole.replace(/^[.,:;!?'"“”«»()[\]،؛؟•·*|_]+/u, '').length : 0;
    const text = digits ? whole.replace(EDGES, '') : whole;
    const own = digits && whole.length === open.length ? open.slice(left, left + text.length) : open;
    runs.push({ text, certainty: Math.min(...own.map(({ certainty }) => certainty)), from: (own[0] as Sign).x, to: (own.at(-1) as Sign).x, digits, arabic: ARABIC.test(whole), line, y: own.reduce((sum, { y }) => sum + y, 0) / own.length });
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
  const figures = seen.flatMap((one) => [...one.latin, ...one.arabic]).filter(({ digits }) => digits);
  /** Another figure that ends where this one begins, or the other way round, on this line or on a piece of it that was found apart. */
  const alone = (run: Run, height: number): boolean => !figures.some((other) => Math.abs(other.y - run.y) < 0.4 * height && ((other.from > run.to && other.from - run.to < BESIDE * height) || (run.from > other.to && run.from - other.to < BESIDE * height)));
  return lines.map(({ height, from, to }, at) => {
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
        const taken = same !== undefined && there.length === 1 && same.text === run.text && certainty >= FIGURE_CERTAINTY && FIGURE.test(run.text) && !foreign && alone(run, height) && alone(same, height);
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
