/** Reads what is on one slide: its shapes in their order, with what of them nobody would see. */
import type { Collector } from '../../extract/blocks.js';
import { refused } from '../../reading/refused.js';
import { isOn, unshaped } from '../packed/package.js';
import { Joined, type Stand } from '../../text/raised.js';
import { leaning } from '../pdf/logical.js';
import { Order, around, type Box, type Placed } from './order.js';
import { Grid, TINY, isColour, sight, spanOf, type Attributes, type Handler } from '../packed/seen.js';

interface Line {
  /** Its text while it is read, and when it is over. */
  readonly said: Joined;
  text: string;
  depth: number;
  /** `true`: a sign stands before it; `undefined`: its place on the slide decides. */
  marked: boolean | undefined;
}
interface Table {
  readonly grid: Grid;
  firstNames: boolean;
  rows: number;
  cells: number;
  cell: { span: number; goesOn: boolean; merged: boolean; bold: boolean; plain: boolean } | undefined;
}
interface Shape {
  hidden: boolean;
  kind: string;
  /** Which box of its layout it is. */
  index: string;
  box: Box | undefined;
  fill: string | undefined;
  readonly lines: Line[];
  table: Table | undefined;
  picture: boolean;
}
/** Where a group puts what is in it. */
interface Group {
  hidden: boolean;
  move(box: Box): Box;
  outer: number[];
  inner: number[];
  readonly holds: (Shape | Group)[];
}
const isShape = (one: Shape | Group): one is Shape => 'lines' in one;

/** On one slide. Each is held against all that lie over it. */
const MOST_SHAPES = 5000;
const THEME: Readonly<Record<string, string>> = { bg1: 'FFFFFF', lt1: 'FFFFFF' };
const SHAPES = new Set(['p:sp', 'p:pic', 'p:graphicFrame', 'p:cxnSp']);
const boxOf = ([x = 0, y = 0, width = 0, height = 0]: readonly number[]): Box => ({ left: x, top: y, right: x + width, bottom: y + height });
const covers = (over: Box, under: Box): boolean => over.left <= under.left && over.top <= under.top && over.right >= under.right && over.bottom >= under.bottom;

export class Slide implements Handler {
  readonly #shapes: Shape[] = [];
  /** The same, as they stand in groups. */
  readonly #tree: (Shape | Group)[] = [];
  readonly #groups: Group[] = [];
  #shape: Shape | undefined;
  #line: Line | undefined;
  /** Names of the elements that are open. */
  readonly #path: string[] = [];
  #numbers: number[] = [];
  #look: { points?: number; colour?: string; struck?: boolean; bold?: boolean; stand?: Stand } = {};
  #skipping = 0;
  #ground: string | undefined;

  constructor(private readonly into: Collector, private readonly size: Box, private readonly usual: (type: string, index: string) => Box | undefined = () => undefined) {}

  open(name: string, given: Attributes): void {
    if (this.#skipping > 0) {
      this.#skipping += 1;
      return;
    }
    // The number of the slide and what was changed of it are no text of it.
    if ((name === 'a:fld' && given.get('type') === 'slidenum') || name === 'm:oMath' || name === 'm:oMathPara' || name === 'a:endParaRPr') {
      if (name.startsWith('m:')) this.into.pictures += 1;
      this.#skipping = 1;
      return;
    }
    const above = this.#path.at(-1) ?? '';
    this.#path.push(name);
    if (name === 'p:grpSp') this.#openGroup();
    else if (SHAPES.has(name)) this.#shape = { hidden: this.#groups.at(-1)?.hidden ?? false, kind: '', index: '', box: undefined, fill: undefined, lines: [], table: undefined, picture: name === 'p:pic' };
    else if (name === 'p:cNvPr') this.#named(given, above);
    else if (name === 'a:off' || name === 'a:ext' || name === 'a:chOff' || name === 'a:chExt') this.#numbers.push(Number(given.get(name.endsWith('ff') ? 'x' : 'cx')), Number(given.get(name.endsWith('ff') ? 'y' : 'cy')));
    else if (name === 'a:srgbClr' || name === 'a:schemeClr') this.#coloured(given.get('val') ?? '', name === 'a:schemeClr', above);
    else if (name === 'a:alpha' && this.#path.at(-4) === 'p:spPr' && this.#shape && Number(given.get('val')) < 100_000) this.#shape.fill = undefined;
    else if (this.#shape) this.#inShape(name, given, this.#shape);
  }

  close(name: string): void {
    if (this.#skipping > 0) {
      this.#skipping -= 1;
      return;
    }
    this.#path.pop();
    if (name === 'p:grpSp') this.#groups.pop();
    else if (name === 'a:xfrm' || name === 'p:xfrm') this.#placed();
    else if (SHAPES.has(name)) {
      if (this.#shape) {
        this.#shapes.push(this.#shape);
        (this.#groups.at(-1)?.holds ?? this.#tree).push(this.#shape);
      }
      if (this.#shapes.length > MOST_SHAPES) throw refused('too_large');
      this.#shape = undefined;
    } else if (name === 'a:p' && this.#line) {
      this.#line.text = this.#line.said.take();
      this.#line = undefined;
    }
    else if (name === 'a:tc') this.#endCell();
    else if (name === 'a:tr' && this.#shape?.table) {
      const { table } = this.#shape;
      table.grid.ended({ names: table.firstNames && table.rows === 1 && 'style' });
    }
  }

  text(text: string): void {
    if (this.#skipping === 0 && this.#path.at(-1) === 'a:t') this.#write(text);
  }

  #openGroup(): void {
    const outer = this.#groups.at(-1);
    const group: Group = {
      hidden: outer?.hidden ?? false, outer: [], inner: [], holds: [],
      move(box) {
        const [x = 0, y = 0, width = 0, height = 0] = group.outer;
        const [fromX = x, fromY = y, fromWidth = width, fromHeight = height] = group.inner;
        const [wide, high] = [fromWidth > 0 ? width / fromWidth : 1, fromHeight > 0 ? height / fromHeight : 1];
        const moved = group.outer.length === 0 ? box : { left: x + (box.left - fromX) * wide, right: x + (box.right - fromX) * wide, top: y + (box.top - fromY) * high, bottom: y + (box.bottom - fromY) * high };
        return outer ? outer.move(moved) : moved;
      },
    };
    (outer?.holds ?? this.#tree).push(group);
    this.#groups.push(group);
  }

  #named(given: Attributes, above: string): void {
    if (!given.has('hidden') || !isOn(given.get('hidden'))) return;
    if (this.#shape) this.#shape.hidden = true;
    else if (above === 'p:nvGrpSpPr') for (const group of this.#groups.slice(-1)) group.hidden = true;
  }

  /** The box of a shape or of a group was read. */
  #placed(): void {
    const numbers = this.#numbers.splice(0);
    const group = this.#groups.at(-1);
    if (this.#shape) this.#shape.box ??= group ? group.move(boxOf(numbers)) : boxOf(numbers);
    else if (group) {
      group.outer.push(...numbers.slice(0, 4));
      group.inner.push(...numbers.slice(4, 8));
    }
  }

  #coloured(value: string, theme: boolean, above: string): void {
    if (above !== 'a:solidFill') return;
    const colour = theme ? THEME[value] : isColour(value) ? value : undefined;
    const of = this.#path.at(-3);
    if (of === 'a:rPr' && colour !== undefined) this.#look.colour = colour;
    // Of the theme it is not known: another theme makes white dark.
    if (of === 'p:spPr' && this.#shape) this.#shape.fill = colour === undefined || theme ? '?' : colour;
    if (of === 'p:bgPr') this.#ground = theme ? undefined : colour;
  }

  #inShape(name: string, given: Attributes, shape: Shape): void {
    const { table } = shape;
    if (name === 'p:ph') [shape.kind, shape.index] = [given.get('type') ?? 'body', given.get('idx') ?? ''];
    else if (name === 'a:p') shape.lines.push((this.#line = { said: new Joined(), text: '', depth: 0, marked: undefined }));
    else if (name === 'a:pPr' && this.#line) this.#line.depth = Math.min(8, Math.max(0, Number(given.get('lvl') ?? 0) || 0));
    else if ((name === 'a:buChar' || name === 'a:buAutoNum' || name === 'a:buBlip') && this.#line) this.#line.marked = true;
    else if (name === 'a:buNone' && this.#line) this.#line.marked = false;
    else if (name === 'a:r' || name === 'a:fld') this.#look = {};
    else if (name === 'a:rPr') this.#lookOf(given);
    else if (name === 'a:br') this.#write(' ');
    else if (name === 'a:tbl') shape.table = { grid: new Grid(), firstNames: false, rows: 0, cells: 0, cell: undefined };
    else if (name === 'a:graphicData' && !/\/table$/.test(given.get('uri') ?? '/table')) shape.picture = true;
    else if (!table) return;
    else if (name === 'a:tblPr') table.firstNames = given.has('firstRow') && isOn(given.get('firstRow'));
    else if (name === 'a:tr') {
      table.rows += 1;
      table.grid.row();
    } else if (name === 'a:tc') {
      table.cell = { span: spanOf(given.get('gridSpan')), goesOn: given.has('vMerge') && isOn(given.get('vMerge')), merged: given.has('hMerge') && isOn(given.get('hMerge')), bold: false, plain: false };
      shape.lines.length = 0;
    }
  }

  #lookOf(given: Attributes): void {
    if (given.has('b')) this.#look.bold = isOn(given.get('b'));
    if (given.has('sz')) this.#look.points = Number(given.get('sz')) / 100;
    if ((given.get('strike') ?? 'noStrike') !== 'noStrike') this.#look.struck = true;
    const lift = Number.parseFloat(given.get('baseline') ?? '0');
    if (lift !== 0 && Number.isFinite(lift)) this.#look.stand = lift > 0 ? 'up' : 'down';
  }

  #endCell(): void {
    const { table, lines = [] } = this.#shape ?? {};
    if (!table?.cell) return;
    const { span, goesOn, merged, bold, plain } = table.cell;
    // What a cell over several columns covers is there as cells of its own, without text.
    const text = lines.map((line) => line.text.trim()).filter((one) => one !== '').join(' ');
    if (!merged) table.grid.cell(text, span, goesOn, bold && !plain);
    else if (text !== '') this.into.hiddenParts += 1;
    lines.length = 0;
    table.cell = undefined;
  }

  #write(raw: string): void {
    if (!this.#line || !this.#shape) return;
    if (raw.trim() !== '') {
      const { points, colour, struck } = this.#look;
      const seen = sight(colour, this.#shape.table ? '?' : (this.#shape.fill ?? this.#ground));
      if (seen === 'hidden' || struck || (points !== undefined && points < TINY)) {
        this.into.hiddenParts += 1;
        return;
      }
      if (seen === 'doubt') this.into.unreadStyles += 1;
      const cell = this.#shape.table?.cell;
      if (cell) cell[this.#look.bold === true ? 'bold' : 'plain'] = true;
    }
    this.#line.said.add(unshaped(raw), this.#look.stand);
  }

  /** Whether a shape is seen where it stands, with what lies over it. */
  #isSeen(shape: Shape, index: number): boolean {
    const { box, hidden } = shape;
    if (hidden) return false;
    if (box && (box.right <= this.size.left || box.bottom <= this.size.top || box.left >= this.size.right || box.top >= this.size.bottom)) return false;
    // A shape that takes its place from the layout is somewhere on the slide.
    const over = this.#shapes.filter((one, at) => at > index && !one.hidden && one.box && covers(one.box, box ?? this.size));
    if (over.some(({ fill, picture }) => fill !== undefined && !picture)) return false;
    // A picture may let through what is behind it.
    if (over.length > 0 && over.some(({ picture }) => picture)) this.into.unreadStyles += 1;
    return true;
  }

  /** The shapes that say something, in the order they are read. */
  #ordered(said: ReadonlySet<Shape>): Shape[] {
    const placed = (one: Shape | Group): Placed<Shape>[] => {
      if (isShape(one)) return said.has(one) ? [{ box: one.box, holds: one }] : [];
      const holds = one.holds.flatMap(placed);
      const boxes = holds.map(({ box }) => box).filter((box) => box !== undefined);
      return holds.length === 0 ? [] : [{ box: boxes.length < holds.length ? undefined : around(boxes), holds }];
    };
    const text = [...said].flatMap(({ lines, table }) => [...lines.map((line) => line.text), table?.grid.flat() ?? '']).join('');
    const order = new Order<Shape>(leaning(text) > 0, (holds): holds is Shape => !Array.isArray(holds));
    const shapes = order.of(this.#tree.flatMap(placed));
    if (order.doubt) this.into.unreadStyles += 1;
    return shapes;
  }

  write(): void {
    for (const shape of this.#shapes) if (shape.kind !== '') shape.box ??= this.usual(shape.kind === 'body' ? '' : shape.kind, shape.index);
    const said = this.#shapes.map((shape, index) => ({ shape, index })).filter(({ shape }) => shape.table || shape.lines.some(({ text }) => text.trim() !== '')).filter(({ shape, index }) => {
      const seen = this.#isSeen(shape, index);
      if (!seen) this.into.hiddenParts += 1;
      return seen;
    }).map(({ shape }) => shape).filter(({ kind }) => kind !== 'sldNum');
    this.into.pictures += this.#shapes.filter(({ picture, hidden }) => picture && !hidden).length;
    const isTitle = ({ kind }: Shape): boolean => kind === 'title' || kind === 'ctrTitle';
    for (const shape of [...said.filter(isTitle), ...this.#ordered(new Set(said.filter((one) => !isTitle(one))))]) this.#say(shape, isTitle(shape));
  }

  #say({ kind, lines, table }: Shape, title: boolean): void {
    if (table) {
      table.grid.write(this.into);
      return;
    }
    if (title) {
      this.into.add(lines.map(({ text }) => text).join(' '), 1);
      return;
    }
    // Lines of the body have signs before them, unless they say they have none.
    const listed = (line: Line): boolean => line.marked ?? (kind === 'body' && lines.filter(({ text }) => text.trim() !== '').length > 1);
    this.into.apart();
    for (const line of lines) {
      if (listed(line)) this.into.item(line.text, line.depth);
      else this.into.add(line.text);
    }
  }
}
