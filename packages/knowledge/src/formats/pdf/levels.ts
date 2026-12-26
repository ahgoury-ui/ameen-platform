/** Puts the letters of a page on their lines, and takes out those that are struck through. */
import { refused } from '../../reading/refused.js';
import type { Stand } from '../../text/raised.js';
import type { Letter, Rule } from './shown.js';

/** What the reader of a page tells of besides the text. */
export interface Counts {
  hiddenParts: number;
  unreadStyles: number;
}
/** A letter on its line, and whether it stands above or below that. */
export interface OnLine extends Letter {
  readonly stand?: Stand | undefined;
}

const MOST_WORK = 20_000_000;
/** What has no width of its own, as U+FEFF, is no space: whoever cleans the text counts it. */
export const isBlank = (text: string): boolean => /^[^\S\ufeff]*$/u.test(text);
export const isCombining = (text: string): boolean => /^\p{M}+$/u.test(text) || /^[\ufc5e-\ufc63\ufe70-\ufe7f]$/u.test(text);

/** Letters with a line through their middle do not hold any more. A line that goes on far beyond them may be of something else. */
export function withoutStruck(letters: readonly Letter[], rules: readonly Rule[], counts: Counts): readonly Letter[] {
  const level = rules.filter((rule) => rule.level);
  if (level.length === 0 || letters.length === 0) return letters;
  const sorted = [...letters].sort((a, b) => a.down - b.down);
  const largest = sorted.reduce((most, { size }) => Math.max(most, size), 0);
  const struck = new Set<Letter>();
  let work = 0;
  for (const { at, from, to } of level) {
    let [low, high] = [0, sorted.length];
    while (low < high) {
      const middle = (low + high) >> 1;
      if ((sorted[middle] as Letter).down <= at) low = middle + 1;
      else high = middle;
    }
    const through: Letter[] = [];
    for (let index = low; index < sorted.length; index += 1) {
      const letter = sorted[index] as Letter;
      work += 1;
      if (work > MOST_WORK) throw refused('too_large');
      if (letter.down > at + 0.5 * largest) break;
      const [high, middle] = [(letter.down - at) / letter.size, (letter.from + letter.to) / 2];
      if (high > 0.13 && high < 0.5 && middle > from && middle < to && !isBlank(letter.text)) through.push(letter);
    }
    const [first] = through;
    if (!first) continue;
    const [left, right] = [Math.min(...through.map((letter) => letter.from)), Math.max(...through.map((letter) => letter.to))];
    if (from < left - 1.5 * first.size || to > right + 1.5 * first.size) counts.unreadStyles += 1;
    else {
      if (through.some((letter) => !struck.has(letter))) counts.hiddenParts += 1;
      for (const letter of through) struck.add(letter);
    }
  }
  if (struck.size === 0) return letters;
  // Half a figure is another one: a word that is struck through in part is left out as a whole.
  for (const { letters: line } of levelsOf(letters)) {
    let word: Letter[] = [];
    const end = (): void => {
      if (word.some((letter) => struck.has(letter)) && !word.every((letter) => struck.has(letter))) {
        counts.unreadStyles += 1;
        for (const letter of word) struck.add(letter);
      }
      word = [];
    };
    for (const letter of line) {
      const last = word.at(-1);
      if (isBlank(letter.text) || (last && letter.from - last.to > 0.2 * letter.size)) end();
      if (!isBlank(letter.text)) word.push(letter);
    }
    end();
  }
  return letters.filter((letter) => !struck.has(letter));
}

interface Level {
  down: number;
  size: number;
  letters: Letter[];
  /** Those of its letters that take room. */
  inked: Letter[];
}

/** Letters whose feet are at one height. */
function levelsOf(letters: readonly Letter[]): Level[] {
  const levels: Level[] = [];
  for (const letter of [...letters].sort((a, b) => a.down - b.down)) {
    const last = levels.at(-1);
    if (last && Math.abs(letter.down - last.down) <= 0.1 * Math.max(letter.size, last.size)) {
      last.letters.push(letter);
      if (letter.size > last.size && !isBlank(letter.text)) [last.down, last.size] = [letter.down, letter.size];
    } else levels.push({ down: letter.down, size: letter.size, letters: [letter], inked: [] });
  }
  for (const level of levels) {
    level.letters.sort((a, b) => a.from - b.from || a.to - b.to);
    level.inked = level.letters.filter(({ text }) => !isBlank(text) && !isCombining(text));
  }
  return levels;
}

/** Whether letters of two heights stand over each other, and how near the nearest of them are side by side. */
function beside({ inked: a }: Level, { inked: b }: Level): { readonly over: boolean; readonly space: number } {
  let [left, right, space] = [0, 0, Infinity];
  while (left < a.length && right < b.length) {
    const [x, y] = [a[left] as Letter, b[right] as Letter];
    const least = 0.3 * Math.min(x.to - x.from, y.to - y.from);
    if (Math.min(x.to, y.to) - Math.max(x.from, y.from) > least) return { over: true, space: 0 };
    space = Math.min(space, Math.max(x.from - y.to, y.from - x.to));
    if (x.to < y.to) left += 1;
    else right += 1;
  }
  return { over: false, space };
}

/** Whether the letters of two heights are on one line: smaller ones a little above or below it are marks, or powers. */
function areOne(above: Level, below: Level): boolean {
  const [large, small] = above.size > below.size ? [above, below] : [below, above];
  const away = Math.abs(above.down - below.down);
  if (away > (small.size <= 0.8 * large.size ? 0.65 : 0.35) * large.size) return false;
  if (small.inked.length === 0) return away <= 0.35 * large.size;
  const { over, space } = beside(above, below);
  return !over && (away <= 0.35 * large.size || space < 0.4 * large.size);
}

/** Letters on one line, from left to right. */
export function rowsOf(letters: readonly Letter[]): OnLine[][] {
  const rows: Level[][] = [];
  const mainOf = (row: readonly Level[]): Level => row.reduce((most, level) => (level.size > most.size ? level : most));
  let work = 0;
  for (const level of levelsOf(letters)) {
    const last = rows.at(-1);
    const main = last && mainOf(last);
    // Many small heights beside one long line are drawn by no program that writes text.
    if (last) work += last.reduce((sum, { inked }) => sum + inked.length + 1, level.inked.length);
    if (work > MOST_WORK) throw refused('too_large');
    if (last && main && areOne(main, level) && !last.some((one) => one !== main && beside(one, level).over)) last.push(level);
    else rows.push([level]);
  }
  return rows.map((levels) => {
    const main = mainOf(levels);
    const all = levels.flatMap(({ letters: some }) => some.map((letter): OnLine => {
      const away = main.down - letter.down;
      const isApart = letter.size <= 0.8 * main.size && Math.abs(away) > 0.12 * main.size && !isBlank(letter.text) && !isCombining(letter.text);
      return isApart ? { ...letter, stand: away > 0 ? 'up' : 'down' } : letter;
    }));
    return levels.length === 1 ? all : all.sort((a, b) => a.from - b.from || a.to - b.to);
  });
}
