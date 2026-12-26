/** What the styles and the numbers of a Word file say of its paragraphs and letters. */
import { refused } from '../../reading/refused.js';
import { isOn, type OfficeFile } from '../packed/package.js';
import { TINY, isColour, type Attributes } from '../packed/seen.js';
import { walk } from '../packed/xml.js';

/** How letters look, where it matters for whether they are seen. */
export interface Look {
  readonly hidden?: boolean;
  readonly colour?: string;
  /** What is behind them: a colour, or `?` for one that is not known. */
  readonly ground?: string;
  readonly points?: number;
  readonly bold?: boolean;
}

export interface Style {
  readonly look: Look;
  readonly level?: number;
  readonly list?: string;
  readonly depth?: number;
}

const HIGHLIGHTS: Readonly<Record<string, string>> = { white: 'FFFFFF', yellow: 'FFFF00', black: '000000' };

/** What one element says of the look of letters. */
export function lookOf(name: string, given: Attributes): Look {
  const value = given.get('w:val');
  if (name === 'w:vanish' || name === 'w:specVanish') return { hidden: isOn(value) };
  if (name === 'w:color') return { colour: value ?? 'auto' };
  if (name === 'w:sz') return { points: Number(value) / 2 };
  if (name === 'w:b') return { bold: isOn(value) };
  if (name === 'w:highlight' && value !== undefined && value !== 'none') return { ground: HIGHLIGHTS[value] ?? '?' };
  if (name === 'w:shd') {
    const fill = given.get('w:fill');
    return fill === undefined || fill === 'auto' ? {} : { ground: isColour(fill) && (value === undefined || value === 'clear') ? fill : '?' };
  }
  return {};
}
export const isTiny = ({ points }: Look): boolean => points !== undefined && points > 0 && points < TINY;

interface Raw {
  based?: string;
  look: Look;
  level?: number;
  list?: string;
  depth?: number;
}

/** 0 to 8, where 9 is a text like any other. */
export const levelOf = (outline: string | undefined): number | undefined => (outline !== undefined && /^[0-8]$/.test(outline) ? Math.min(6, Number(outline) + 1) : undefined);

export class Styles {
  readonly #raw = new Map<string, Raw>();
  readonly #ready = new Map<string, Style>();
  readonly #usual: Raw = { look: {} };
  /** The style of a paragraph that names none. */
  usual: string | undefined;

  constructor(file: OfficeFile) {
    const xml = file.text(file.related(file.main, 'styles'));
    if (xml === undefined) return;
    let current: Raw | undefined;
    walk(xml, {
      open: (name, given) => {
        const value = given.get('w:val');
        if (name === 'w:rPrDefault') current = this.#usual;
        else if (name === 'w:style') {
          current = { look: {} };
          const id = given.get('w:styleId') ?? '';
          this.#raw.set(id, current);
          if (given.get('w:type') === 'paragraph' && given.has('w:default') && isOn(given.get('w:default'))) this.usual = id;
        } else if (!current) return;
        else if (name === 'w:name') {
          const [, heading] = /^heading ([1-9])$/i.exec(value ?? '') ?? [];
          const level = /^title$/i.test(value ?? '') ? 1 : heading === undefined ? undefined : Math.min(6, Number(heading));
          if (level !== undefined) current.level = level;
        } else if (name === 'w:basedOn' && value !== undefined) current.based = value;
        else if (name === 'w:outlineLvl') {
          const level = levelOf(value);
          if (level !== undefined) current.level ??= level;
        } else if (name === 'w:numId' && value !== undefined) current.list = value;
        else if (name === 'w:ilvl') current.depth = Number(value) || 0;
        else current.look = { ...current.look, ...lookOf(name, given) };
      },
      close: (name) => {
        if (name === 'w:style' || name === 'w:rPrDefault') current = undefined;
      },
    });
  }

  get(id: string | undefined): Style {
    const key = id ?? '';
    const found = this.#ready.get(key);
    if (found) return found;
    const chain: Raw[] = [];
    for (let raw = this.#raw.get(key); raw; raw = raw.based === undefined ? undefined : this.#raw.get(raw.based)) {
      if (chain.includes(raw) || chain.length >= 20) throw refused('malformed');
      chain.unshift(raw);
    }
    const style = Object.assign({}, this.#usual, ...chain, { look: Object.assign({}, this.#usual.look, ...chain.map(({ look }) => look)) }) as Style;
    this.#ready.set(key, style);
    return style;
  }
}

interface Step {
  format: string;
  text: string;
  start: number;
}

/** Counts what is numbered, for the numbers that have words: a customer asks for "Article 5". */
export class Numbers {
  readonly #kinds = new Map<string, Map<number, Step>>();
  readonly #lists = new Map<string, string>();
  readonly #counts = new Map<string, number[]>();

  constructor(file: OfficeFile) {
    const xml = file.text(file.related(file.main, 'numbering'));
    if (xml === undefined) return;
    let [kind, step, list]: [Map<number, Step> | undefined, Step | undefined, string | undefined] = [undefined, undefined, undefined];
    walk(xml, {
      open: (name, given) => {
        const value = given.get('w:val') ?? '';
        if (name === 'w:abstractNum') this.#kinds.set(given.get('w:abstractNumId') ?? '', (kind = new Map<number, Step>()));
        else if (name === 'w:lvl' && kind) kind.set(Number(given.get('w:ilvl')), (step = { format: 'decimal', text: '', start: 1 }));
        else if (name === 'w:num') list = given.get('w:numId');
        else if (name === 'w:abstractNumId' && list !== undefined) this.#lists.set(list, value);
        else if (!step) return;
        else if (name === 'w:numFmt') step.format = value;
        else if (name === 'w:lvlText') step.text = value;
        else if (name === 'w:start') step.start = Number(value) || 0;
      },
      close: (name) => {
        if (name === 'w:abstractNum') kind = undefined;
        if (name === 'w:lvl') step = undefined;
      },
    });
  }

  /** What stands before a paragraph of a list. `undefined`: it is no item, because nothing marks it as one. */
  next(list: string, depth: number): string | undefined {
    const kind = this.#lists.get(list) ?? '';
    const steps = this.#kinds.get(kind);
    const step = steps?.get(depth);
    if (!steps || !step) return '';
    const counts = this.#counts.get(kind) ?? [];
    this.#counts.set(kind, counts);
    counts[depth] = (counts[depth] ?? step.start - 1) + 1;
    counts.length = depth + 1;
    if (step.format === 'none' && step.text === '') return undefined;
    if (step.format === 'bullet' || !/\p{L}{2}/u.test(step.text)) return '';
    return step.text.replace(/%([1-9])/g, (_all, level: string) => {
      const at = Number(level) - 1;
      return steps.get(at)?.format === 'decimal' ? String(counts[at] ?? steps.get(at)?.start ?? 1) : '';
    }).trim();
  }
}
