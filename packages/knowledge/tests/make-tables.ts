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
  /** A raised sign stands behind it. */
  readonly mark?: boolean;
  /** Its words stand in two lines. */
  readonly wrapped?: boolean;
  /** The value of a column more, so near that it seems to be the end of this text. */
  readonly near?: string;
}
/** `crooked`: on a page, one of its cells stands over two columns, or it has a column more than those above. `hidden`: the file has it and nobody sees it. */
export type Kind = 'names' | 'data' | 'section' | 'total' | 'title' | 'crooked' | 'hidden';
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
  /** A sentence that stands above it. */
  readonly note?: string | undefined;
  /** It stands beside the one before it, on a page and on a sheet. */
  readonly beside?: boolean;
}
export interface Truth {
  /** What its column is called, for each column its cell goes over. */
  readonly names: ReadonlySet<string>;
  /** What its row is called, and the row of a table that stands beside it. */
  readonly rows: Set<string>;
  /** The places in its row it may have. Not known where the whole of a column is empty. */
  readonly places?: ReadonlySet<number> | undefined;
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
type Form = 'plain' | 'comma' | 'percent' | 'SAR' | 'days';
const LETTERS = { latin: 'abcdefghijklmnopqrstuvwxyz', arabic: 'بتجحدرسصطعفقكلمن' };

export interface Wishes {
  readonly script?: 'latin' | 'arabic';
  /** Nothing in the file can mark a row. */
  readonly unmarked?: boolean;
  /** Tables stand beside each other. */
  readonly sided?: boolean;
  /** Words such as "free" stand among the figures also in plain tables. */
  readonly words?: boolean;
  /** The file has cells over several columns or rows. */
  readonly merged?: boolean;
  /** It is drawn on a page, where a text alone in its row and in bold letters is a heading. */
  readonly drawn?: boolean;
  /** All that may go wrong, or only plain tables. */
  readonly plain?: boolean;
  /** Plain tables, each with rows of another one right below it. */
  readonly stray?: boolean;
}

/** One document. */
export class Maker {
  readonly #truth = new Map<string, Truth>();
  readonly #words: (typeof WORDS)['latin' | 'arabic'];
  readonly #letters: string;
  #names = 0;
  #figure = 0;
  readonly #used = new Set<number>();
  #small = 0;
  #heading: string | undefined;
  #sections: readonly string[] = [];

  constructor(readonly dice: Dice, private readonly wishes: Wishes = {}) {
    this.#words = WORDS[wishes.script ?? 'latin'];
    this.#letters = LETTERS[wishes.script ?? 'latin'];
  }

  /** A word with two letters behind it that stand nowhere else. */
  #name(from: readonly string[]): string {
    const { length } = this.#letters;
    const at = this.#names;
    this.#names += 1;
    return `${this.dice.one(from)} ${this.#letters[Math.floor(at / length) % length]}${this.#letters[at % length]}`;
  }

  /** What is told, and the figure by which it is found again. */
  #value(form: Form): readonly [text: string, figure: string] {
    do this.#figure = 100 + this.dice.below(this.dice.one([900, 9000, 90_000]));
    while (this.#used.has(this.#figure) || (this.#figure >= 1900 && this.#figure < 2100));
    this.#used.add(this.#figure);
    const plain = String(this.#figure);
    const figure = form === 'percent' ? `${plain.slice(0, -2)}.${plain.slice(-2)}` : form === 'comma' && plain.length > 3 ? `${plain.slice(0, -3)},${plain.slice(-3)}` : plain;
    return [form === 'percent' ? `${figure}%` : form === 'SAR' ? `SAR ${figure}` : form === 'days' ? `${figure} days` : figure, figure];
  }

  #forms(wide: number): readonly Form[] {
    return Array.from({ length: wide }, () => this.dice.one(this.wishes.script === 'arabic' ? ['plain', 'comma', 'percent'] as const : ['plain', 'comma', 'percent', 'SAR', 'days'] as const));
  }

  /** Names that look like values: amounts, bare numbers, years, "free". `undefined`: nobody could tell that they are names, by the values above and below them. */
  #values(above: readonly Form[], below: readonly Form[], bold: boolean): readonly MadeRow[] | undefined {
    const { dice, wishes } = this;
    const [way, wide] = [dice.below(4), below.length];
    const kinds = new Set([...above.slice(1), ...below.slice(1)].map((form) => (form === 'percent' || form === 'days' ? form : 'amount')));
    if (!bold && way !== 3 && kinds.has('amount')) return undefined;
    const first = 2019 + dice.below(4);
    const cells = Array.from({ length: wide }, (_, column) => (column === 0 ? this.#name(this.#words.rows) : way === 0 ? this.#value(wishes.script === 'arabic' ? 'comma' : 'SAR')[0] : way === 1 ? String(this.#small += 1) : way === 2 ? String(first + column) : dice.one(this.#words.values)));
    return [{ kind: 'names', bold, cells: cells.map((text) => ({ text })) }];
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

  /** `narrow`: its last cells are empty, because it is of another table with fewer columns. */
  #row(names: readonly string[], section: string, plain: boolean, forms: readonly Form[], how: { readonly kind?: 'data' | 'total' | 'crooked'; readonly narrow?: boolean; readonly known?: boolean } = {}): MadeRow {
    const { dice, wishes } = this;
    const { kind = 'data', narrow = false, known = true } = how;
    const label = this.#name(this.#words.rows);
    const own = (at: readonly number[]): Truth => ({ names: new Set(at.map((column) => names[column] as string)), rows: new Set([label]), places: known ? new Set(at) : undefined, section, heading: this.#heading, sections: this.#sections, plain });
    const near = kind === 'crooked' && dice.is(0.7) ? this.#value('plain') : undefined;
    if (near) this.#truth.set(near[1], { ...own([0]), places: undefined });
    const cells: (Cell | undefined)[] = [{ text: label, wrapped: !plain && kind === 'data' && dice.is(0.05), ...(near ? { near: near[0] } : {}) }];
    for (let column = 1; column < names.length;) {
      const across = !plain && !narrow && kind !== 'crooked' && wishes.merged && dice.is(0.08) ? Math.min(names.length - column, 2 + dice.below(2)) : 1;
      if ((narrow && column === names.length - 1) || (!plain && kind !== 'crooked' && dice.is(0.06))) cells.push({ text: '' });
      else if ((!plain || wishes.words) && kind !== 'crooked' && dice.is(0.06)) cells.push({ text: dice.one(this.#words.values) });
      else {
        const [text, figure] = this.#value(!plain && dice.is(0.05) ? 'plain' : forms[column] as Form);
        cells.push({ text, ...(across > 1 ? { across } : {}), ...(!plain && kind === 'data' && dice.is(0.05) ? { mark: true } : {}) }, ...Array.from({ length: across - 1 }, () => undefined));
        this.#truth.set(figure, { ...own(Array.from({ length: across }, (_, at) => column + at)), ...(kind === 'crooked' ? { places: undefined } : {}) });
        column += across;
        continue;
      }
      column += 1;
    }
    const bold = kind === 'total' && dice.is(0.7);
    // On a page, a label in bold letters with nothing beside it is a heading.
    if (bold && cells.slice(1).every((one) => one?.text === '')) this.#sections = [...this.#sections, label];
    return { kind, cells, bold };
  }

  /** Rows of another table right below, whose names are not there: its title stands in the first column and it has fewer columns, or its cells do not stand under those names. */
  #stray(wide: number, forms: readonly Form[], known: boolean): readonly MadeRow[] {
    const none = Array.from({ length: wide }, () => '\u0000');
    if (this.wishes.drawn && this.dice.is(0.6)) return [this.#row(none, '', false, forms, { kind: 'crooked', known })];
    const title = this.#name(this.#words.sections);
    this.#sections = [...this.#sections, title];
    return [{ kind: 'title', cells: [{ text: title }, ...none.slice(1).map(() => ({ text: '' }))], bold: false }, this.#row(none, '', false, forms, { narrow: true, known })];
  }

  /** Another table right below, in the same columns. */
  #next(names: readonly string[], forms: readonly Form[], known: boolean): { readonly names: readonly string[]; readonly forms: readonly Form[]; readonly rows: readonly MadeRow[]; readonly section?: string } {
    const { dice, wishes } = this;
    const { length: wide } = names;
    const below = this.#forms(wide);
    if (wide > 2 && dice.is(0.3)) return { names: names.map(() => '\u0000'), forms: below, rows: this.#stray(wide, forms, known) };
    const bold = wishes.unmarked !== true && dice.is(0.5);
    const values = dice.is(0.5) ? this.#values(forms, below, bold) : undefined;
    if (values) return { names: values[0]?.cells.map((one) => one?.text ?? '') ?? [], forms: below, rows: values };
    const heads = this.#heads(wide, bold, dice.is(0.2));
    return { names: heads.names, forms: below, rows: heads.rows };
  }

  /** `simple`: nothing but one row of names and rows, to stand beside another. */
  table(most = 5, beside = false): Made {
    const { dice, wishes } = this;
    const plain = wishes.plain === true || wishes.stray === true;
    // Without a heading of its own it stands below all that came since the last one.
    if (!beside && dice.is(0.6)) [this.#heading, this.#sections] = [this.#name(this.#words.headings), []];
    const note = !plain && !beside && dice.is(0.15) ? `${this.#name(this.#words.headings)}, ${this.#name(this.#words.headings)}.` : undefined;
    if (note !== undefined) this.#sections = [...this.#sections, note];
    const wide = 2 + dice.below((beside ? 3 : most) - 1);
    const named = plain || beside || !dice.is(0.08);
    const heads = this.#heads(wide, plain || dice.is(0.85), !plain && !beside && dice.is(0.25));
    let [names, forms] = [named ? heads.names : heads.names.map(() => '\u0000'), this.#forms(wide)];
    const rows: MadeRow[] = named ? [...heads.rows] : [];
    let [section, simple] = ['', named && heads.rows.length === 1 && heads.names[0] !== ''];
    for (let count = 2 + dice.below(5); count > 0; count -= 1) {
      if (!plain && !beside && dice.is(0.1)) {
        simple = false;
        section = this.#name(this.#words.sections);
        this.#sections = [...this.#sections, section];
        rows.push({ kind: 'section', cells: [{ text: section, across: wide }, ...Array.from({ length: wide - 1 }, () => undefined)], bold: dice.is(0.6) });
      }
      if (!plain && !beside && rows.length > heads.rows.length && dice.is(0.15)) {
        // Another table right below, whose names nothing marks, or bold letters do.
        [simple, section] = [false, ''];
        const next = this.#next(names, forms, named);
        [names, forms] = [next.names, next.forms];
        rows.push(...next.rows);
        if (rows.at(-1)?.kind !== 'names') break;
      }
      if (!plain && !beside && dice.is(0.04)) rows.push({ kind: 'hidden', bold: false, cells: names.map((_, column) => ({ text: column === 0 ? 'SECRET' : '7777777' })) });
      rows.push(this.#row(names, section, plain, forms, { known: named }));
    }
    if (wishes.stray && wide > 2) rows.push(...this.#stray(wide, forms, named));
    else if (rows.at(-1)?.kind === 'data' && dice.is(0.2)) rows.push(this.#row(names, section, plain, forms, { kind: 'total', narrow: rows.at(-2)?.kind === 'title', known: named }));
    return { heading: this.#heading, rows, wide, heads: named ? heads.rows.length : 0, plain: plain && simple, note, beside };
  }

  /** Two tables side by side: a row of one is beside a row of the other. */
  #besides(left: Made, right: Made): void {
    for (const [at, row] of left.rows.entries()) {
      const both = [row, right.rows[at]];
      const labels = both.flatMap((one) => (one?.cells[0] && one.kind !== 'names' ? [one.cells[0].text] : []));
      for (const own of this.#truth.values()) if (labels.some((label) => own.rows.has(label))) for (const label of labels) own.rows.add(label);
    }
    // How many places the other one takes, nobody who reads the row has to know.
    for (const own of this.#truth.values()) if (right.rows.some(({ cells }) => own.rows.has(cells[0]?.text ?? ''))) Object.assign(own, { places: undefined });
  }

  document(count: number, most?: number): Document {
    const made: { readonly before: string | undefined; readonly table: Made }[] = [];
    for (let at = 0; at < count; at += 1) {
      made.push({ before: this.#heading, table: this.table(most) });
      const { table } = made.at(-1) as { readonly table: Made };
      if (this.wishes.plain || !this.wishes.sided || table.wide > 3 || table.rows.some(({ kind }) => kind !== 'names' && kind !== 'data') || !this.dice.is(0.4)) continue;
      const right = this.table(most, true);
      this.#besides(table, right);
      made.push({ before: this.#heading, table: right });
    }
    return { tables: made.map(({ before, table }) => (before === table.heading ? { ...table, heading: undefined } : table)), truth: this.#truth };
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

/** Holds what was read against what is true. `places`: whether a value without a name has to keep its place in its row. */
export function compared({ truth, tables }: Document, blocks: readonly Block[], passages: readonly { readonly heading: string; readonly text: string }[], places = true): Told {
  const wrong: string[] = [];
  let [found, plain, named] = [0, 0, 0];
  const rows = new Set([...truth.values()].flatMap((own) => [...own.rows]));
  const names = new Set([...truth.values()].flatMap((own) => [...own.names]));
  const headings = new Set([...truth.values()].flatMap((own) => (own.heading === undefined ? [] : [own.heading])));
  // Of what stands above a figure, only a heading or a section of another table is wrong. A name or a label in letters like those of headings is still what stands there.
  const above = new Set([...truth.values()].flatMap((own) => [...own.sections, ...(own.heading === undefined ? [] : [own.heading])]));
  /** A heading that looks like any other line is told as one, with the sentence below it or as a row. */
  const headingIn = (line: string): string | undefined => {
    const last = line.slice(line.lastIndexOf(': ') + 1).trim().replace(/\.$/, '').replace(/^(?:–; )+/, '');
    return [...headings].find((one) => last === one || last.startsWith(`${one} `));
  };
  let heading: string | undefined;
  const all = blocks.map(({ text, level }) => {
    heading = headingIn(text) ?? (level === undefined ? heading : text);
    return { text, heading, maybe: undefined, over: '' };
  });
  // The same lines once more as they are quoted, below the line that goes along with them.
  let [current, maybe, before]: [string | undefined, string | undefined, string] = [undefined, undefined, ''];
  const quoted = passages.flatMap(({ heading: path, text }) => {
    if (path !== before) [current, maybe, before] = [path === '' ? undefined : path.split(' › ').at(-1), undefined, path];
    const parts = text.split('\n\n');
    return parts.flatMap((part, at) => {
      const lines = part.split('\n');
      const over = lines.findLast((line, index) => index < lines.length - 1 && !line.startsWith('- ') && line.includes('; ') && line.split('; ').some((one) => names.has(one))) ?? '';
      return lines.map((line) => {
        const said = line.replace(/^\s*- /, '');
        const found = headingIn(said);
        // A short line at the end of a passage may be said there of the table above it, as a note is.
        if (found !== undefined) [current, maybe] = at > 0 && at === parts.length - 1 && lines.length === 1 ? [current, found] : [found, undefined];
        return { text: said, heading: current, maybe, over };
      });
    });
  });
  // Nothing of a table may be missing, but the name of a column in which nothing stands.
  const whole = all.map(({ text }) => text).join('\n');
  if (whole.includes('SECRET') || whole.includes('7777777')) wrong.push('what nobody sees is told');
  for (const { note } of tables) if (note !== undefined && !whole.includes(note)) wrong.push(`"${note}" is not told`);
  for (const { kind, cells } of tables.flatMap(({ rows: made }) => made)) {
    if (kind === 'hidden') continue;
    const missing = cells.flatMap((one) => (one && !(one.wrapped || kind === 'crooked' ? one.text.split(' ') : [one.text]).every((word) => whole.includes(word)) ? [one.text] : []));
    if (missing.length > 0 && (kind !== 'names' || missing.length === cells.filter((one) => one && one.text !== '').length)) wrong.push(`"${missing.join('", "')}" is not told`);
  }
  for (const [figure, own] of truth) {
    const sign = new RegExp(`(?<![\\p{N}.,])${escaped(figure)}(?![.,]?\\p{N})`, 'u');
    const once = all.filter(({ text }) => sign.test(text));
    const again = quoted.filter(({ text }) => sign.test(text));
    if (once.length > 0) found += 1;
    if (again.length === 0) wrong.push(`${figure} is in no passage`);
    if (own.plain) plain += 1;
    let isNamed = once.length > 0;
    for (const { text, heading: told, maybe, over } of [...once, ...again]) {
      const [, under = '', rest = text] = /^(?:([^;:]*) – )?([^]*)$/u.exec(text) ?? [];
      if (under !== '' && under !== own.section && under !== own.heading) wrong.push(`${figure}: under "${under}" in "${text}"`);
      const labels = [...rows].filter((row) => text.includes(row));
      if (labels.some((label) => !own.rows.has(label))) wrong.push(`${figure}: beside "${labels.join(', ')}" in "${text}"`);
      if (told !== undefined && above.has(told) && own.heading !== undefined && told !== own.heading && maybe !== own.heading && !own.sections.includes(told)) wrong.push(`${figure}: below the heading "${told}" and not "${own.heading}"`);
      const fields = rest.split('; ');
      for (const [place, field] of fields.entries()) {
        if (!sign.test(field)) continue;
        const [, name] = /^(.*?): /u.exec(field) ?? [];
        if (name !== undefined && !own.names.has(name)) wrong.push(`${figure}: "${name}" for "${[...own.names].join('" or "')}" in "${text}"`);
        if (name !== undefined) continue;
        isNamed = false;
        // Of a sheet, also what stands before the table is said.
      const label = fields.findIndex((field) => [...own.rows].some((row) => field.includes(row)));
      // A dash tells an empty place, and dots that nobody knows which are.
      const isWithout = fields.length > 1 && !text.includes(' … ') && fields.every((one) => !one.includes(': '));
        if (places && isWithout && own.places && !own.places.has(place - Math.max(0, label))) wrong.push(`${figure}: at place ${place} and not ${[...own.places].join()} in "${text}"`);
        const called = over.split('; ')[place];
        if (over !== '' && !own.names.has(called ?? '')) wrong.push(`${figure}: below "${called}" of "${over}" in "${text}"`);
      }
    }
    if (own.plain && isNamed) named += 1;
  }
  return { wrong, found, plain, named };
}
