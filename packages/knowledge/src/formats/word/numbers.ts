/** Counts the numbered paragraphs of a Word file as Word does: a customer asks for "Article 5", and the file holds the number nowhere. */
import { isOn, type OfficeFile } from '../packed/package.js';
import { walk } from '../packed/xml.js';
import type { Styles } from './styles.js';

interface Step {
  format: string;
  text: string;
  start: number;
  /** A paragraph of a level above does not make it begin again. */
  goesOn: boolean;
  /** All its numbers are written in digits. */
  digits: boolean;
  /** The style whose paragraphs are of this level. */
  style: string | undefined;
}
interface List {
  kind: string;
  /** Levels this list has for itself, and where they begin in it. */
  readonly own: Map<number, Step>;
  readonly starts: Map<number, number>;
  used: boolean;
}
/** What Word has at most: levels of a list, and letters before a paragraph. */
const [LEVELS, MOST_TEXT] = [9, 255];
const levelOf = (given: ReadonlyMap<string, string>): number => ((level) => (Number.isInteger(level) && level >= 0 && level < LEVELS ? level : LEVELS))(Number(given.get('w:ilvl')));
type Steps = ReadonlyMap<number, Step>;

const ALPHA = 'أبتثجحخدذرزسشصضطظعغفقكلمنهوي';
const ABJAD = 'أبجدهوزحطيكلمنسعفصقرشتثخذضظغ';
const ROMAN: readonly (readonly [number, string])[] = [[1000, 'M'], [900, 'CM'], [500, 'D'], [400, 'CD'], [100, 'C'], [90, 'XC'], [50, 'L'], [40, 'XL'], [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I']];

function roman(value: number): string {
  let [rest, text] = [value, ''];
  for (const [worth, sign] of ROMAN) for (; rest >= worth; rest -= worth) text += sign;
  return text;
}

/** One letter, and the same one twice behind the last of them. */
const letter = (value: number, letters: string): string => (letters[(value - 1) % letters.length] as string).repeat(Math.floor((value - 1) / letters.length) + 1);

/** A number in one of the forms Word has. `undefined`: one that is not known here. */
function written(value: number, format: string): string | undefined {
  if (format === 'decimal') return String(value);
  if (format === 'decimalZero') return String(value).padStart(2, '0');
  if (format === 'none' || format === 'bullet') return '';
  if (value < 1 || value > 3000) return undefined;
  if (format === 'upperRoman') return roman(value);
  if (format === 'lowerRoman') return roman(value).toLowerCase();
  if (format === 'upperLetter') return letter(value, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ');
  if (format === 'lowerLetter') return letter(value, 'abcdefghijklmnopqrstuvwxyz');
  if (format === 'arabicAlpha') return letter(value, ALPHA);
  return format === 'arabicAbjad' ? letter(value, ABJAD) : undefined;
}

export class Numbers {
  readonly #kinds = new Map<string, Map<number, Step>>();
  /** Kinds that are described with a style. */
  readonly #linked = new Map<string, string>();
  readonly #lists = new Map<string, List>();
  readonly #counts = new Map<string, (number | undefined)[]>();
  /** Numbers with words that could not be told. */
  untold = 0;

  constructor(file: OfficeFile, private readonly styles: Styles) {
    const xml = file.text(file.related(file.main, 'numbering'));
    if (xml === undefined) return;
    let [id, kind, step, list, level]: [string, Map<number, Step> | undefined, Step | undefined, List | undefined, number] = ['', undefined, undefined, undefined, 0];
    walk(xml, {
      open: (name, given) => {
        const value = given.get('w:val') ?? '';
        if (name === 'w:abstractNum') this.#kinds.set((id = given.get('w:abstractNumId') ?? ''), (kind = new Map<number, Step>()));
        else if (name === 'w:num') this.#lists.set(given.get('w:numId') ?? '', (list = { kind: '', own: new Map<number, Step>(), starts: new Map<number, number>(), used: false }));
        else if (name === 'w:numStyleLink' && kind) this.#linked.set(id, value);
        else if (name === 'w:abstractNumId' && list) list.kind = value;
        else if (name === 'w:lvlOverride') level = levelOf(given);
        else if (name === 'w:startOverride' && list) list.starts.set(level, Number(value) || 0);
        else if (name === 'w:lvl') (kind ?? list?.own)?.set(levelOf(given), (step = { format: 'decimal', text: '', start: 1, goesOn: false, digits: false, style: undefined }));
        else if (!step) return;
        else if (name === 'w:numFmt') step.format = value;
        else if (name === 'w:lvlText') step.text = value.slice(0, MOST_TEXT);
        else if (name === 'w:start') step.start = Number(value) || 0;
        else if (name === 'w:lvlRestart') step.goesOn = value === '0';
        else if (name === 'w:isLgl') step.digits = isOn(given.get('w:val'));
        else if (name === 'w:pStyle') step.style = value;
      },
      close: (name) => {
        if (name === 'w:abstractNum') kind = undefined;
        if (name === 'w:num') list = undefined;
        if (name === 'w:lvl') step = undefined;
      },
    });
  }

  #kindOf({ kind }: List): string {
    const style = this.#linked.get(kind);
    const other = style === undefined ? undefined : this.#lists.get(this.styles.get(style).list ?? '')?.kind;
    return other ?? kind;
  }

  /** The level a style stands for in a list. */
  depthOf(list: string, style: string | undefined): number | undefined {
    const found = this.#lists.get(list);
    if (!found || style === undefined) return undefined;
    return [...(this.#kinds.get(this.#kindOf(found)) ?? [])].find(([, step]) => step.style === style)?.[0];
  }

  /** What stands before a paragraph of a list. `undefined`: it is no item, because nothing marks it as one. */
  next(id: string, depth: number): string | undefined {
    const list = this.#lists.get(id);
    if (!list) return '';
    const kind = this.#kindOf(list);
    const usual = this.#kinds.get(kind);
    const steps: Steps = list.own.size === 0 ? (usual ?? new Map<number, Step>()) : new Map([...(usual ?? []), ...list.own]);
    const step = steps.get(depth);
    if (!step) return '';
    const counts = this.#counts.get(kind) ?? [];
    this.#counts.set(kind, counts);
    const first = (at: number): number => list.starts.get(at) ?? steps.get(at)?.start ?? 1;
    // A list that begins anew does so with its first paragraph.
    if (!list.used) for (const at of list.starts.keys()) counts[at] = undefined;
    list.used = true;
    counts[depth] = (counts[depth] ?? first(depth) - 1) + 1;
    for (let at = depth + 1; at < counts.length; at += 1) if (steps.get(at)?.goesOn !== true) counts[at] = undefined;
    if (step.format === 'none' && step.text === '') return undefined;
    // A number alone is not said: only one with words is asked for.
    if (step.format === 'bullet' || !/[\p{L}§]/u.test(step.text)) return '';
    let known = true;
    const text = step.text.replace(/%([1-9])/g, (_all, one: string) => {
      const at = Number(one) - 1;
      const number = written(counts[at] ?? first(at), step.digits ? 'decimal' : (steps.get(at)?.format ?? 'decimal'));
      known &&= number !== undefined;
      return number ?? '';
    }).trim();
    if (known) return text;
    this.untold += 1;
    return '';
  }
}
