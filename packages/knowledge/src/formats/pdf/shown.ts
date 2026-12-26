/** Goes over what a page of a PDF draws, in its order, and tells each letter that is seen, where it stands, and how large it is. */
import type { OPS } from 'pdfjs-dist';
import { refused } from '../../reading/refused.js';
import { TINY, sight } from '../packed/seen.js';
import { Ground, around, at, common, times, type Box, type Colour, type Matrix } from './paint.js';
import { figuresOf } from './path.js';

export interface Letter {
  readonly text: string;
  /** Where it begins and ends on its line, and how far down the page the line is, all turned so that the line is level. */
  readonly from: number;
  readonly to: number;
  readonly down: number;
  readonly size: number;
  readonly bold: boolean;
  /** In degrees, of its line. */
  readonly turned: number;
}
/** A line of a table or of a frame. */
export interface Rule {
  readonly level: boolean;
  readonly at: number;
  readonly from: number;
  readonly to: number;
}
export interface Shown {
  readonly letters: readonly Letter[];
  readonly rules: readonly Rule[];
  /** Small round or square signs, as they stand before the items of a list. */
  readonly dots: readonly Box[];
  readonly hidden: number;
  readonly doubts: number;
  readonly pictures: number;
}
export interface Glyph {
  readonly unicode?: string;
  readonly width?: number;
  readonly isSpace?: boolean;
  readonly originalCharCode?: number;
}
export interface Font {
  readonly name?: string;
  readonly bold?: boolean;
  readonly vertical?: boolean;
  readonly isType3Font?: boolean;
  readonly fontMatrix?: readonly number[];
  /** Names of letters by the codes that draw them: those the file gives, and those of the usual list under them. */
  readonly differences?: ReadonlyMap<number, string>;
  readonly defaultEncoding?: readonly (string | undefined)[];
  readonly composite?: boolean;
  readonly isSymbolicFont?: boolean;
}
export interface PageDrawn {
  readonly codes: typeof OPS;
  readonly steps: readonly number[];
  readonly given: readonly unknown[];
  readonly matrix: Matrix;
  readonly width: number;
  readonly height: number;
  font(name: string): Font | undefined;
  isOn(part: unknown): boolean;
}

interface State {
  matrix: Matrix;
  clip: Box;
  fill: Colour;
  line: Colour;
  alpha: number;
  /** Of the group it is in. */
  through: number;
  lineAlpha: number;
  font: Font | undefined;
  size: number;
  between: number;
  words: number;
  wide: number;
  leading: number;
  rise: number;
  mode: number;
  masked: boolean;
}
interface Written {
  readonly letter: Letter;
  readonly x: number;
  readonly y: number;
  readonly paint: number;
  readonly seen: 'seen' | 'hidden' | 'doubt';
  /** Letters written in one go are told of once. */
  readonly go: number;
}
const MOST_LETTERS = 300_000;
const MOST_RULES = 20_000;
/** States within each other. Programs that write PDF use a few dozen. */
const MOST_SAVED = 10_000;
const [UNSEEN, TO_CLIP] = [3, 7];
const NAMES: Readonly<Record<string, string>> = { zero: '0', one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9' };
const numberIn = (value: unknown, usual = 0): number => (typeof value === 'number' && Number.isFinite(value) ? value : usual);

export class Drawing {
  #state: State;
  readonly #saved: State[] = [];
  readonly #written: Written[] = [];
  readonly #rules: Rule[] = [];
  readonly #dots: Box[] = [];
  readonly #ground: Ground;
  readonly #page: Box;
  /** For each marked part that is open: whether it is shown. */
  readonly #marked: boolean[] = [];
  #text: Matrix = [1, 0, 0, 1, 0, 0];
  #start: Matrix = [1, 0, 0, 1, 0, 0];
  #go = 0;
  #pictures = 0;
  /** Fonts that may show something else than they say. */
  readonly #strange = new Set<Font>();
  readonly #do: ReadonlyMap<number, (given: readonly unknown[]) => void>;

  constructor(private readonly drawn: PageDrawn) {
    this.#page = { left: 0, top: 0, right: drawn.width, bottom: drawn.height };
    this.#state = { matrix: drawn.matrix, clip: this.#page, fill: '000000', line: '000000', alpha: 1, through: 1, lineAlpha: 1, font: undefined, size: 0, between: 0, words: 0, wide: 1, leading: 0, rise: 0, mode: 0, masked: false };
    this.#ground = new Ground(drawn.width, drawn.height);
    this.#do = this.#steps();
  }

  #steps(): Map<number, (given: readonly unknown[]) => void> {
    const [o, set] = [this.drawn.codes, (change: Partial<State>): void => void Object.assign(this.#state, change)];
    const picture = (closed: boolean) => (): void => this.#picture(closed && !this.#state.masked);
    const move = (x: number, y: number): void => void (this.#text = this.#start = times(this.#start, [1, 0, 0, 1, x, y]));
    const unknown = { fill: '?' };
    return new Map<number, (given: readonly unknown[]) => void>([
      [o.save, () => this.#save()], [o.restore, () => this.#restore()],
      [o.transform, (given) => set({ matrix: times(this.#state.matrix, given as unknown as Matrix) })],
      [o.setGState, ([list]) => this.#set(list as readonly (readonly [string, unknown])[])],
      [o.setFillRGBColor, ([colour]) => set({ fill: String(colour).slice(1).toUpperCase() })], [o.setStrokeRGBColor, ([colour]) => set({ line: String(colour).slice(1).toUpperCase() })],
      [o.setFillColorN, () => set(unknown)], [o.setStrokeColorN, () => set({ line: '?' })], [o.setFillTransparent, () => set({ alpha: 0 })], [o.setStrokeTransparent, () => set({ lineAlpha: 0 })],
      [o.beginText, () => void (this.#text = this.#start = [1, 0, 0, 1, 0, 0])],
      [o.setFont, ([name, size]) => set({ font: this.drawn.font(String(name)), size: numberIn(size) })],
      [o.setCharSpacing, ([value]) => set({ between: numberIn(value) })], [o.setWordSpacing, ([value]) => set({ words: numberIn(value) })], [o.setHScale, ([value]) => set({ wide: numberIn(value, 100) / 100 })],
      [o.setLeading, ([value]) => set({ leading: -numberIn(value) })], [o.setTextRise, ([value]) => set({ rise: numberIn(value) })], [o.setTextRenderingMode, ([value]) => set({ mode: numberIn(value) })],
      [o.moveText, ([x, y]) => move(numberIn(x), numberIn(y))], [o.setLeadingMoveText, ([x, y]) => (set({ leading: numberIn(y) }), move(numberIn(x), numberIn(y)))], [o.nextLine, () => move(0, this.#state.leading)],
      [o.setTextMatrix, (given) => void (this.#text = this.#start = (typeof given[0] === 'number' ? given : given[0]) as unknown as Matrix)],
      [o.showText, ([glyphs]) => this.#write(glyphs as readonly (Glyph | number)[])],
      [o.constructPath, ([step, data, box]) => this.#path(Number(step), data, box)],
      [o.shadingFill, () => this.#paint(this.#state.clip, '?', true)],
      [o.paintImageXObject, picture(true)], [o.paintInlineImageXObject, picture(true)], [o.paintInlineImageXObjectGroup, picture(false)], [o.paintImageXObjectRepeat, picture(false)],
      [o.paintImageMaskXObject, picture(false)], [o.paintImageMaskXObjectGroup, picture(false)], [o.paintImageMaskXObjectRepeat, picture(false)], [o.paintSolidColorImageMask, () => this.#paint(around(this.#state.matrix, [0, 0, 1, 1]), this.#state.fill, this.#state.alpha * this.#state.through >= 0.9)],
      [o.paintFormXObjectBegin, ([matrix, box]) => (this.#save(), this.#within(matrix, box))], [o.paintFormXObjectEnd, () => this.#restore()],
      [o.beginGroup, ([group]) => (this.#save(), this.#group(group as { readonly matrix?: unknown; readonly bbox?: unknown; readonly smask?: unknown }))], [o.endGroup, () => this.#restore()],
      [o.beginMarkedContent, () => void this.#marked.push(true)], [o.beginMarkedContentProps, ([tag, part]) => void this.#marked.push(tag !== 'OC' || this.drawn.isOn(part))], [o.endMarkedContent, () => void this.#marked.pop()],
    ]);
  }

  #save(): void {
    if (this.#saved.length >= MOST_SAVED) throw refused('too_deep');
    this.#saved.push({ ...this.#state });
  }

  #restore(): void {
    this.#state = this.#saved.pop() ?? this.#state;
  }

  #within(matrix: unknown, box: unknown): void {
    const [state, isRow] = [this.#state, (value: unknown): value is ArrayLike<number> => typeof value === 'object' && value !== null && 'length' in value];
    if (isRow(matrix) && matrix.length === 6) state.matrix = times(state.matrix, Array.from(matrix) as unknown as Matrix);
    if (isRow(box) && box.length === 4) state.clip = common(state.clip, around(state.matrix, Array.from(box) as unknown as [number, number, number, number]));
  }

  /** What is drawn as one is seen through as one. */
  #group({ matrix, bbox, smask }: { readonly matrix?: unknown; readonly bbox?: unknown; readonly smask?: unknown }): void {
    const outer = this.#state.matrix;
    this.#within(matrix, bbox);
    Object.assign(this.#state, { matrix: outer, through: this.#state.through * this.#state.alpha, alpha: 1, lineAlpha: 1, masked: this.#state.masked || Boolean(smask) });
  }

  #set(list: readonly (readonly [string, unknown])[]): void {
    const state = this.#state;
    for (const [key, value] of list) {
      if (key === 'ca') state.alpha = numberIn(value, 1);
      else if (key === 'CA') state.lineAlpha = numberIn(value, 1);
      else if (key === 'SMask') state.masked = value !== false && value !== null;
      else if (key === 'Font' && Array.isArray(value)) [state.font, state.size] = [this.drawn.font(String(value[0])), numberIn(value[1])];
      // Mixed with what is behind them, letters have a colour of their own.
      else if (key === 'BM' && value !== 'source-over' && value !== 'normal' && value !== 'Normal') state.fill = '?';
    }
  }

  get #isShown(): boolean {
    return !this.#marked.includes(false);
  }

  #paint(box: Box, colour: Colour, closed: boolean): void {
    if (this.#isShown && this.#state.alpha * this.#state.through > 0.05) this.#ground.paint(common(box, this.#state.clip), { colour: closed && !this.#state.masked ? colour : '?', closed: closed && !this.#state.masked });
  }

  #picture(closed: boolean): void {
    if (!this.#isShown) return;
    const box = common(around(this.#state.matrix, [0, 0, 1, 1]), this.#state.clip);
    // Dots and lines that are made of pictures have nothing written in them.
    if (box.right - box.left >= 12 && box.bottom - box.top >= 8) this.#pictures += 1;
    // `SMask: false` stands before a picture that lets something through, and is taken back behind it.
    this.#paint(box, '?', closed && this.#state.alpha * this.#state.through >= 0.9 && !this.#through);
  }

  #through = false;

  #path(step: number, data: unknown, minmax: unknown): void {
    const [o, state] = [this.drawn.codes, this.#state];
    const row = Array.isArray(data) ? (data[0] as ArrayLike<number> | null) : null;
    const clips = this.#clip;
    this.#clip = false;
    const figures = row === null || row === undefined || typeof row !== 'object' || !('length' in row) ? [] : figuresOf(row, state.matrix);
    if (this.#isShown) {
      const fills = [o.fill, o.eoFill, o.fillStroke, o.eoFillStroke, o.closeFillStroke, o.closeEOFillStroke].includes(step as never);
      const strokes = [o.stroke, o.closeStroke, o.fillStroke, o.eoFillStroke, o.closeFillStroke, o.closeEOFillStroke].includes(step as never);
      for (const { box, plain } of figures) {
        if (fills) this.#paint(box, plain ? state.fill : '?', plain && state.alpha * state.through >= 0.9);
        const [wide, high] = [box.right - box.left, box.bottom - box.top];
        if (this.#dots.length < 2000 && wide > 1.5 && wide < 8 && Math.abs(wide - high) < 0.2 * wide) this.#dots.push(box);
        this.#rule(box, plain && strokes, fills);
      }
    }
    if (!clips) return;
    const box = minmax as ArrayLike<number> | null;
    if (box && box.length === 4) state.clip = common(state.clip, around(state.matrix, Array.from(box) as unknown as [number, number, number, number]));
  }
  #clip = false;

  /** A thin box is a line, and one that is drawn around has four. */
  #rule({ left, top, right, bottom }: Box, framed: boolean, filled: boolean): void {
    if (this.#rules.length > MOST_RULES || (!framed && !filled)) return;
    const [wide, high] = [right - left, bottom - top];
    if (high < 3 && wide > 10) this.#rules.push({ level: true, at: (top + bottom) / 2, from: left, to: right });
    else if (wide < 3 && high > 5) this.#rules.push({ level: false, at: (left + right) / 2, from: top, to: bottom });
    else if (framed && wide > 10 && high > 5) this.#rules.push({ level: true, at: top, from: left, to: right }, { level: true, at: bottom, from: left, to: right }, { level: false, at: left, from: top, to: bottom }, { level: false, at: right, from: top, to: bottom });
  }

  #write(glyphs: readonly (Glyph | number)[]): void {
    const state = this.#state;
    const { font, size, wide, rise } = state;
    if (!font || !Array.isArray(glyphs)) return;
    this.#go += 1;
    if (font.vertical || font.isType3Font) this.#strange.add(font);
    const unit = Math.abs(numberIn(font.fontMatrix?.[0], 0.001)) || 0.001;
    let along = 0;
    for (const glyph of glyphs) {
      if (typeof glyph === 'number') {
        along -= (glyph * size) / 1000;
        continue;
      }
      const width = numberIn(glyph.width) * unit * size;
      const matrix = times(times(state.matrix, this.#text), [wide, 0, 0, 1, along * wide, rise]);
      this.#letter(glyph, font, matrix, width, size);
      along += width + state.between + (glyph.isSpace ? state.words : 0);
    }
    this.#text = times(this.#text, [1, 0, 0, 1, along * wide, 0]);
  }

  #letter({ unicode = '', originalCharCode }: Glyph, font: Font, matrix: Matrix, width: number, size: number): void {
    if (unicode === '' || this.#written.length >= MOST_LETTERS) return;
    const [[x0, y0], [x1, y1], [x2, y2]] = [at(matrix, 0, 0), at(matrix, width, 0), at(matrix, width / 2, size * 0.3)];
    const [length, high] = [Math.hypot(matrix[0], matrix[1]), Math.hypot(matrix[2], matrix[3]) * Math.abs(size)];
    if (!Number.isFinite(length + high + x0 + y0)) return;
    // Letters drawn in a mirror go the way they are read.
    const angle = length === 0 ? 0 : Math.atan2(matrix[1] * Math.sign(size || 1), matrix[0] * Math.sign(size || 1));
    const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
    const level = (x: number, y: number): number => x * cos + y * sin;
    const [from, to] = [level(x0, y0), level(x1, y1)];
    const paint = this.#ground.at(x2, y2);
    this.#says(font, originalCharCode, unicode);
    this.#written.push({
      letter: { text: unicode, from: Math.min(from, to), to: Math.max(from, to), down: y0 * cos - x0 * sin, size: high, bold: font.bold === true || /bold|black|heavy/i.test(font.name ?? ''), turned: (Math.round((angle * 180) / Math.PI) + 360) % 360 },
      x: x2, y: y2, paint, seen: this.#sight(x2, y2, high, this.#ground.colour(paint)), go: this.#go,
    });
  }

  #sight(x: number, y: number, high: number, ground: Colour): 'seen' | 'hidden' | 'doubt' {
    const { clip, mode, fill, line, alpha, through, lineAlpha, masked } = this.#state;
    const { left, top, right, bottom } = this.#page;
    if (!this.#isShown || mode === UNSEEN || mode === TO_CLIP || high < TINY || x < left || x > right || y < top || y > bottom || x < clip.left || x > clip.right || y < clip.top || y > clip.bottom) return 'hidden';
    const [filled, lined] = [mode % 4 !== 1 && alpha * through > 0.1, (mode % 4 === 1 || mode % 4 === 2) && lineAlpha * through > 0.1];
    if (!filled && !lined) return 'hidden';
    if (masked || (filled ? fill : line) === '?') return 'doubt';
    const seen = [...(filled ? [sight(fill, ground)] : []), ...(lined ? [sight(line, ground)] : [])];
    return seen.includes('seen') ? 'seen' : seen.includes('doubt') ? 'doubt' : 'hidden';
  }

  /** A font may name the letter it draws and say that it is another: what is copied is then not what is seen. */
  #says(font: Font, code: number | undefined, unicode: string): void {
    if (code === undefined || font.composite || this.#strange.has(font)) return;
    const given = font.differences instanceof Map ? font.differences.get(code) as string | undefined : undefined;
    const name = given ?? (font.isSymbolicFont ? undefined : font.defaultEncoding?.[code]);
    if (name === undefined) return;
    const drawn = /^[A-Za-z]$/.test(name) ? name : NAMES[name];
    if (drawn !== undefined && unicode.normalize('NFKC') !== drawn) this.#strange.add(font);
  }

  show(): Shown {
    const { steps, given, codes } = this.drawn;
    for (const [index, step] of steps.entries()) {
      const with_ = (given[index] ?? []) as readonly unknown[];
      if (step === codes.clip || step === codes.eoClip) this.#clip = true;
      this.#through = step === codes.setGState ? with_.flat(2).includes('SMask') : step === codes.paintImageXObject || step === codes.beginMarkedContentProps ? this.#through : false;
      this.#do.get(step)?.(with_);
    }
    const letters: Letter[] = [];
    const [hidden, doubts] = [new Set<number>(), new Set<number>()];
    for (const { letter, x, y, paint, seen, go } of this.#written) {
      const later = seen === 'hidden' ? seen : this.#ground.later(x, y, paint);
      const found = later === 'seen' ? seen : later;
      if (found !== 'hidden') letters.push(letter);
      if (letter.text.trim() === '') continue;
      if (found === 'hidden') hidden.add(go);
      if (found === 'doubt') doubts.add(go);
    }
    return { letters, rules: this.#rules, dots: this.#dots, hidden: hidden.size, doubts: doubts.size + this.#strange.size, pictures: this.#pictures };
  }
}
