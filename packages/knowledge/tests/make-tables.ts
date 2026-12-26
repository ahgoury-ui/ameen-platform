/**
 * Invents documents full of tables, of which it is known for each figure what it is a figure of:
 * the names of its column, its row, the row that heads it and the heading above. Each figure and
 * each name is there once, so that one that is told under a name of another is found.
 */
export interface Cell {
  readonly text: string;
  /** Over how many columns and rows it goes. */
  readonly across?: number;
  readonly down?: number;
}
export type Kind = 'names' | 'data' | 'section' | 'total';
export interface MadeRow {
  readonly kind: Kind;
  /** One for each place in which a cell begins: `undefined` where one from above or from the left goes on. */
  readonly cells: readonly (Cell | undefined)[];
  readonly bold: boolean;
}
export interface Made {
  readonly heading: string | undefined;
  readonly rows: readonly MadeRow[];
  readonly wide: number;
  /** The rows of names that the file may mark, at the beginning. */
  readonly heads: number;
  /** One row of names and nothing that could be taken for another. */
  readonly plain: boolean;
}
export interface Truth {
  /** What its column is called, for each column its cell goes over. */
  readonly names: ReadonlySet<string>;
  readonly row: string;
  readonly section: string;
  readonly heading: string | undefined;
  /** The rows that head others below that heading, down to it. */
  readonly sections: readonly string[];
  readonly plain: boolean;
}
export interface Document {
  readonly tables: readonly Made[];
  readonly truth: ReadonlyMap<string, Truth>;
}

export class Dice {
  constructor(private state: number) {}
  next(): number {
    this.state = (this.state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(this.state ^ (this.state >>> 15), 1 | this.state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  }
  below(most: number): number {
    return Math.floor(this.next() * most);
  }
  is(chance: number): boolean {
    return this.next() < chance;
  }
  one<T>(list: readonly T[]): T {
    return list[this.below(list.length)] as T;
  }
}

const WORDS = {
  latin: { names: ['Classic', 'Gold', 'Fee', 'Price', 'Limit', 'Weekday', 'Notes', '1 year', '3 years', 'To 5 kg', 'Over 9 kg', 'Fee 2026'], rows: ['Annual', 'Late', 'Suite', 'Box', 'Room 12', 'Copy'], groups: ['Low', 'High', 'Summer'], sections: ['Small', 'Large', 'Extras'], headings: ['Cards', 'Loans', 'Rooms', 'Parcels'], values: ['free', 'on request', 'included'] },
  arabic: { names: ['الذهبية', 'الرسوم', 'السعر', 'الحد', 'سنة 1', 'حتى 5 كجم'], rows: ['سنوي', 'تأخير', 'جناح', 'صندوق'], groups: ['الصيف', 'الشتاء'], sections: ['صغير', 'كبير'], headings: ['البطاقات', 'الغرف'], values: ['مجانا', 'عند الطلب'] },
} as const;
const LETTERS = { latin: 'abcdefghijklmnopqrstuvwxyz', arabic: 'بتجحدرسصطعفقكلمن' };

export interface Wishes {
  readonly script?: 'latin' | 'arabic';
  /** The file has cells over several columns or rows. */
  readonly merged?: boolean;
  /** It is drawn on a page, where a text alone in its row and in bold letters is a heading. */
  readonly drawn?: boolean;
  /** All that may go wrong, or only plain tables. */
  readonly plain?: boolean;
}

/** One document. */
export class Maker {
  readonly #truth = new Map<string, Truth>();
  readonly #words: (typeof WORDS)['latin' | 'arabic'];
  readonly #letters: string;
  #names = 0;
  #figure: number;
  #heading: string | undefined;
  #sections: readonly string[] = [];

  constructor(readonly dice: Dice, private readonly wishes: Wishes = {}) {
    this.#words = WORDS[wishes.script ?? 'latin'];
    this.#letters = LETTERS[wishes.script ?? 'latin'];
    this.#figure = 1000 + dice.below(50);
  }

  /** A word with two letters behind it that stand nowhere else. */
  #name(from: readonly string[]): string {
    const { length } = this.#letters;
    const at = this.#names;
    this.#names += 1;
    return `${this.dice.one(from)} ${this.#letters[Math.floor(at / length) % length]}${this.#letters[at % length]}`;
  }

  /** What is told, and the figure by which it is found again. */
  #value(): readonly [text: string, figure: string] {
    this.#figure += 1 + this.dice.below(9);
    const plain = String(this.#figure);
    const way = this.dice.below(this.wishes.script === 'arabic' ? 3 : 7);
    const figure = way === 1 ? `${plain.slice(0, -3)},${plain.slice(-3)}` : way === 2 ? `${plain.slice(0, -2)}.${plain.slice(-2)}` : plain;
    return [way === 2 ? `${figure}%` : way === 3 ? `SAR ${figure}` : way === 4 ? `${figure} days` : figure, figure];
  }

  /** Rows that name columns, and what each column is called by them. */
  #heads(wide: number, bold: boolean, two: boolean): { readonly rows: readonly MadeRow[]; readonly names: readonly string[] } {
    const { names, groups } = this.#words;
    // The corner may be empty.
    const below = Array.from({ length: wide }, (_, column) => (column === 0 && !this.wishes.plain && (wide > 2 || !this.wishes.drawn) && this.dice.is(0.1) ? '' : this.#name(column === 0 ? this.#words.rows : names)));
    if (!two || wide < 3) return { rows: [{ kind: 'names', cells: below.map((text) => ({ text })), bold }], names: below };
    const [over, called]: [(Cell | undefined)[], string[]] = [[{ text: '', down: 1 }], [below[0] as string]];
    for (let column = 1; column < wide;) {
      const across = Math.min(wide - column, 1 + this.dice.below(3));
      const text = this.#name(groups);
      over.push({ text, across }, ...Array.from({ length: across - 1 }, () => undefined));
      for (let one = 0; one < across; one += 1) called.push(`${text} ${below[column + one]}`);
      column += across;
    }
    // The name of the rows stands beside both.
    if (this.dice.is(0.5)) return { rows: [{ kind: 'names', cells: [{ text: below[0] as string, down: 2 }, ...over.slice(1)], bold }, { kind: 'names', cells: [undefined, ...below.slice(1).map((text) => ({ text }))], bold }], names: called };
    return { rows: [{ kind: 'names', cells: over, bold }, { kind: 'names', cells: below.map((text) => ({ text })), bold }], names: called };
  }

  #row(names: readonly string[], section: string, plain: boolean, kind: 'data' | 'total' = 'data'): MadeRow {
    const label = this.#name(this.#words.rows);
    const cells: (Cell | undefined)[] = [{ text: label }];
    for (let column = 1; column < names.length;) {
      const across = !plain && this.wishes.merged && this.dice.is(0.08) ? Math.min(names.length - column, 2 + this.dice.below(2)) : 1;
      if (!plain && this.dice.is(0.06)) cells.push({ text: '' });
      else if (this.dice.is(0.1)) cells.push({ text: this.dice.one(this.#words.values) });
      else {
        const [text, figure] = this.#value();
        cells.push({ text, ...(across > 1 ? { across } : {}) }, ...Array.from({ length: across - 1 }, () => undefined));
        this.#truth.set(figure, { names: new Set(names.slice(column, column + across)), row: label, section, heading: this.#heading, sections: this.#sections, plain });
        column += across;
        continue;
      }
      column += 1;
    }
    const bold = kind === 'total' && this.dice.is(0.7);
    // On a page, a label in bold letters with nothing beside it is a heading.
    if (bold && cells.slice(1).every((one) => one?.text === '')) this.#sections = [...this.#sections, label];
    return { kind, cells, bold };
  }

  table(most = 5): Made {
    const { dice, wishes } = this;
    const plain = wishes.plain === true;
    // Without a heading of its own it stands below all that came since the last one.
    if (dice.is(0.6)) [this.#heading, this.#sections] = [this.#name(this.#words.headings), []];
    const wide = 2 + dice.below(most - 1);
    const named = plain || !dice.is(0.08);
    const heads = this.#heads(wide, plain || dice.is(0.85), !plain && dice.is(0.25));
    let names = named ? heads.names : heads.names.map(() => '\u0000');
    const rows: MadeRow[] = named ? [...heads.rows] : [];
    let [section, simple] = ['', named && heads.rows.length === 1 && heads.names[0] !== ''];
    for (let count = 2 + dice.below(5); count > 0; count -= 1) {
      if (!plain && dice.is(0.1)) {
        simple = false;
        section = this.#name(this.#words.sections);
        this.#sections = [...this.#sections, section];
        rows.push({ kind: 'section', cells: [{ text: section, across: wide }, ...Array.from({ length: wide - 1 }, () => undefined)], bold: dice.is(0.6) });
      }
      if (!plain && dice.is(0.08)) {
        // Another table right below, whose names nothing marks, or bold letters do.
        simple = false;
        section = '';
        const next = this.#heads(wide, dice.is(0.5), dice.is(0.2));
        names = next.names;
        rows.push(...next.rows);
      }
      rows.push(this.#row(names, section, plain));
    }
    if (dice.is(0.2)) rows.push(this.#row(names, section, plain, 'total'));
    return { heading: this.#heading, rows, wide, heads: named ? heads.rows.length : 0, plain: plain && simple };
  }

  document(count: number, most?: number): Document {
    const tables = Array.from({ length: count }, () => ({ before: this.#heading, table: this.table(most) }));
    return { tables: tables.map(({ before, table }) => (before === table.heading ? { ...table, heading: undefined } : table)), truth: this.#truth };
  }
}

export interface Block {
  readonly text: string;
  readonly level?: number | undefined;
}
export interface Told {
  /** Figures that were told with something that is not their own, and with what. */
  readonly wrong: readonly string[];
  readonly found: number;
  /** Of those in plain tables: all, and those with the name of their column. */
  readonly plain: number;
  readonly named: number;
}

const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Holds what was read against what is true. */
export function compared({ truth, tables }: Document, blocks: readonly Block[]): Told {
  const wrong: string[] = [];
  let [found, plain, named] = [0, 0, 0];
  const rows = new Set([...truth.values()].map(({ row }) => row));
  const headings = new Set([...truth.values()].map((own) => own.heading));
  let heading: string | undefined;
  const all = blocks.map(({ text, level }) => {
    // A heading that looks like any other line is told as one.
    const last = text.slice(text.lastIndexOf(': ') + 1).trim();
    if (level !== undefined || headings.has(last)) heading = level === undefined ? last : text;
    return { text, heading, own: [...rows].filter((row) => text.includes(row)) };
  });
  // Nothing of a table may be missing, but the name of a column in which nothing stands.
  const whole = all.map(({ text }) => text).join('\n');
  for (const { kind, cells } of tables.flatMap(({ rows: made }) => made)) {
    const missing = cells.flatMap((one) => (one && !whole.includes(one.text) ? [one.text] : []));
    if (missing.length > 0 && (kind !== 'names' || missing.length === cells.filter((one) => one && one.text !== '').length)) wrong.push(`"${missing.join('", "')}" is not told`);
  }
  for (const [figure, own] of truth) {
    const sign = new RegExp(`(?<![\\p{N}.,])${escaped(figure)}(?![.,]?\\p{N})`, 'u');
    const told = all.filter(({ text }) => sign.test(text));
    if (told.length > 0) found += 1;
    if (own.plain) plain += 1;
    let isNamed = told.length > 0;
    for (const { text, heading: above, own: labels } of told) {
      const [, under = '', rest = text] = /^(?:([^;:]*) – )?([^]*)$/u.exec(text) ?? [];
      if (under !== '' && under !== own.section && under !== own.heading) wrong.push(`${figure}: under "${under}" in "${text}"`);
      if (labels.some((label) => label !== own.row)) wrong.push(`${figure}: beside "${labels.join(', ')}" in "${text}"`);
      if (above !== undefined && own.heading !== undefined && above !== own.heading && !own.sections.includes(above)) wrong.push(`${figure}: below the heading "${above}" and not "${own.heading}"`);
      for (const field of rest.split('; ').filter((one) => sign.test(one))) {
        const [, name] = /^(.*?): /u.exec(field) ?? [];
        if (name === undefined) isNamed = false;
        else if (!own.names.has(name)) wrong.push(`${figure}: "${name}" for "${[...own.names].join('" or "')}" in "${text}"`);
      }
    }
    if (own.plain && isNamed) named += 1;
  }
  return { wrong, found, plain, named };
}
