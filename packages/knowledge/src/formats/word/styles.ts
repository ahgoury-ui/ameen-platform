/** What the styles of a Word file say of its paragraphs and letters. */
import type { Stand } from '../../text/raised.js';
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
  /** Struck through: it does not hold any more. */
  readonly struck?: boolean;
  readonly stand?: Stand | undefined;
}

export interface Style {
  readonly look: Look;
  /** Of a table: the letters of its first row are bold. */
  readonly boldHead?: boolean;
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
  if (name === 'w:strike' || name === 'w:dstrike') return { struck: isOn(value) };
  if (name === 'w:vertAlign') return { stand: value === 'superscript' ? 'up' : value === 'subscript' ? 'down' : undefined };
  // Letters lifted by hand, in halves of a point.
  if (name === 'w:position') return Math.abs(Number(value)) >= 4 ? { stand: Number(value) > 0 ? 'up' : 'down' } : {};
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
  boldHead?: boolean;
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
    /** The part of a table that is described. */
    let part: string | undefined;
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
        else if (name === 'w:tblStylePr') part = given.get('w:type') ?? '';
        else if (part !== undefined) {
          if (part === 'firstRow' && name === 'w:b') current.boldHead = isOn(value);
        }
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
        if (name === 'w:tblStylePr') part = undefined;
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
