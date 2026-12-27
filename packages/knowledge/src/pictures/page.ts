/**
 * Takes the one picture out of a page of a PDF that is nothing else: a scanned page (decision 0085).
 * What a person sees is the picture and what is painted over it, cut to the page. So a page where
 * anything else is painted, or where a part of the picture is cut away, is not read: a name under a
 * black bar would be told.
 */
import type { OPS, PDFPageProxy } from 'pdfjs-dist';
import { Collector } from '../extract/blocks.js';
import { guarded, openPdf } from '../formats/pdf/open.js';
import { around, times, type Box, type Matrix } from '../formats/pdf/paint.js';
import { Pace } from '../pace.js';
import { refused } from '../reading/refused.js';
import { upright } from './jpeg.js';
import { assertSides, greyOf, type Picture } from './picture.js';

type Codes = typeof OPS;
/** How the library packs what it unpacked: a bit for each dot, or a byte for each of three or four colours. */
const [BITS, COLOURS, COLOURS_AND_ALPHA] = [1, 2, 3];
interface Dots {
  readonly width: number;
  readonly height: number;
  readonly kind: number;
  readonly data: Uint8Array | Uint8ClampedArray;
}
/** How much of the picture may lie off the page, or be cut from it, as a share of the page. */
const OFF = 0.01;
/** How much of the page the picture covers at least. */
const COVERS = 0.5;
const INVISIBLE = 3;

/** Changes nothing that is seen, or only text: a page with text that is seen is not given here. */
const harmlessOf = (o: Codes): ReadonlySet<number> => new Set([
  o.dependency, o.setLineWidth, o.setLineCap, o.setLineJoin, o.setMiterLimit, o.setDash, o.setRenderingIntent, o.setFlatness, o.setCharSpacing, o.setWordSpacing, o.setHScale, o.setLeading, o.setFont, o.setTextRise, o.moveText, o.setLeadingMoveText,
  o.setTextMatrix, o.nextLine, o.beginText, o.endText, o.setFillRGBColor, o.setStrokeRGBColor, o.setFillColorN, o.setStrokeColorN, o.setFillGray, o.setStrokeGray, o.setFillColorSpace, o.setStrokeColorSpace, o.setFillCMYKColor, o.setStrokeCMYKColor, o.markPoint, o.markPointProps, o.beginMarkedContent, o.endMarkedContent,
]);

interface Placed {
  readonly name: string;
  readonly matrix: Matrix;
  readonly clip: Box;
}

const form = () => refused('picture_form', 'the page is not one picture and nothing else');
const isRow = (value: unknown, length: number): value is ArrayLike<number> => typeof value === 'object' && value !== null && (value as ArrayLike<number>).length === length;
const row = (value: ArrayLike<number>): number[] => Array.from(value);

/** The one picture of a page, where it stands and what of it is seen. Refuses whatever it does not know. */
function placedOn(codes: Codes, steps: readonly number[], given: readonly unknown[], start: Matrix, page: Box): Placed {
  const harmless = harmlessOf(codes);
  let state = { matrix: start, clip: page, mode: 0 };
  let [clips, placed]: [boolean, Placed | undefined] = [false, undefined];
  const saved: (typeof state)[] = [];
  const within = (box: ArrayLike<number>): void => {
    const [a, b] = [state.clip, around(state.matrix, row(box) as [number, number, number, number])];
    state = { ...state, clip: { left: Math.max(a.left, b.left), top: Math.max(a.top, b.top), right: Math.min(a.right, b.right), bottom: Math.min(a.bottom, b.bottom) } };
  };
  steps.forEach((step, index) => {
    const with_ = (given[index] ?? []) as readonly unknown[];
    if (harmless.has(step)) return;
    if (step === codes.save) saved.push(state);
    else if (step === codes.restore || step === codes.paintFormXObjectEnd) state = saved.pop() ?? state;
    else if (step === codes.transform) state = { ...state, matrix: times(state.matrix, with_ as unknown as Matrix) };
    else if (step === codes.setTextRenderingMode) state = { ...state, mode: Number(with_[0]) };
    else if (step === codes.paintFormXObjectBegin) {
      saved.push(state);
      if (isRow(with_[0], 6)) state = { ...state, matrix: times(state.matrix, row(with_[0]) as unknown as Matrix) };
      if (isRow(with_[1], 4)) within(with_[1]);
    } else if (step === codes.clip || step === codes.eoClip) clips = true;
    else if (step === codes.constructPath && with_[0] === codes.endPath) {
      // Only a plain box, of which the box around it says all, may cut something away.
      if (clips && (!isRow(with_[2], 4) || !isBox(with_[1]))) throw form();
      if (clips) within(with_[2] as ArrayLike<number>);
      clips = false;
    } else if (step === codes.endPath) clips = false;
    // The text layer of a program that read the page before: nobody sees it, and it is not what we go by.
    else if (step === codes.showText && state.mode === INVISIBLE) return;
    else if (step === codes.setGState && isPlainState(with_[0])) return;
    else if (step === codes.paintImageXObject && !placed) placed = { name: String(with_[0]), matrix: state.matrix, clip: state.clip };
    // Parts of a tagged document. A layer that can be switched off is not one of them.
    else if (step === codes.beginMarkedContentProps && with_[0] !== 'OC') return;
    else throw form();
  });
  if (!placed) throw form();
  return placed;
}

/** Four corners and nothing round. */
const isBox = (data: unknown): boolean => {
  const path = Array.isArray(data) ? (data[0] as ArrayLike<number> | null) : null;
  if (typeof path !== 'object' || path === null || !(path.length >= 12 && path.length <= 16)) return false;
  const values = row(path);
  const points: [number, number][] = [];
  for (let at = 0; at < values.length;) {
    const step = values[at] as number;
    if (step === 4) at += 1;
    else if (step === 0 || step === 1) (points.push([values[at + 1] as number, values[at + 2] as number]), (at += 3));
    else return false;
  }
  return points.every(([x, y], at) => at === 0 || x === points[at - 1]?.[0] || y === points[at - 1]?.[1]) && new Set(points.map(([x]) => x)).size === 2 && new Set(points.map(([, y]) => y)).size === 2;
};

/** Nothing seen through, nothing masked, nothing mixed. */
const isPlainState = (list: unknown): boolean => Array.isArray(list) && (list as readonly (readonly [string, unknown])[]).every(([key, value]) => (key === 'ca' || key === 'CA' ? value === 1 : key === 'SMask' ? value === false : key === 'BM' ? value === 'source-over' || value === 'Normal' : key !== 'TR'));

function greyDots({ width, height, kind, data }: Dots): Uint8Array {
  const grey = new Uint8Array(width * height);
  const wide = (width + 7) >> 3;
  if (data.length < (kind === BITS ? wide * height : width * height * (kind === COLOURS ? 3 : 4)) || ![BITS, COLOURS, COLOURS_AND_ALPHA].includes(kind)) throw form();
  if (kind === BITS) for (let y = 0, dot = 0; y < height; y += 1) for (let x = 0; x < width; x += 1, dot += 1) grey[dot] = (data[y * wide + (x >> 3)] as number) & (128 >> (x & 7)) ? 255 : 0;
  else {
    for (let dot = 0, at = 0; dot < grey.length; dot += 1, at += kind === COLOURS ? 3 : 4) {
      const shade = greyOf(data[at] as number, data[at + 1] as number, data[at + 2] as number);
      grey[dot] = kind === COLOURS ? shade : 255 - Math.round(((255 - shade) * (data[at + 3] as number)) / 255);
    }
  }
  return grey;
}

/** How the picture is held, by where its corners come to stand, in the numbers of `upright`. The matrix is of a page whose rows go down; a picture's go up. */
function heldBy([a, b, c, d]: Matrix, wide: number): number {
  const small = 0.02 * wide;
  if (Math.abs(b) < small && Math.abs(c) < small) return a > 0 ? (d < 0 ? 1 : 4) : d < 0 ? 2 : 3;
  // On its side: to the right along the picture is up or down on the page.
  if (Math.abs(a) < small && Math.abs(d) < small) return b > 0 ? (c > 0 ? 6 : 5) : c > 0 ? 7 : 8;
  throw form();
}

/** Notes, stamps and black bars that were put on the page. A link shows nothing. */
async function assertNothingOver(page: PDFPageProxy): Promise<void> {
  const notes = await page.getAnnotations() as readonly Record<string, unknown>[];
  if (notes.some(({ subtype }) => subtype !== 'Link' && subtype !== 'Popup')) throw form();
}

const dotsOf = (page: PDFPageProxy, name: string): Promise<Dots> => new Promise((resolve, reject) => {
  const from = name.startsWith('g_') ? page.commonObjs : page.objs;
  from.get(name, (value: unknown) => (value !== null && typeof value === 'object' && (value as Partial<Dots>).data !== undefined ? resolve(value as Dots) : reject(form())));
});

export async function pageOf(bytes: Uint8Array, number: number): Promise<Picture> {
  const { document, library, wire } = await openPdf(bytes, new Collector(1, new Pace()), true);
  return guarded(async () => {
    if (number > document.numPages) throw refused('malformed');
    const page = await document.getPage(number);
    await assertNothingOver(page);
    const view = page.getViewport({ scale: 1 });
    const steps = await page.getOperatorList({ annotationMode: 0 });
    const { name, matrix, clip } = placedOn(library.OPS, steps.fnArray, steps.argsArray as readonly unknown[], view.transform as unknown as Matrix, { left: 0, top: 0, right: view.width, bottom: view.height });
    const box = around(matrix, [0, 0, 1, 1]);
    const [offX, offY] = [OFF * view.width, OFF * view.height];
    if (box.left < clip.left - offX || box.top < clip.top - offY || box.right > clip.right + offX || box.bottom > clip.bottom + offY) throw form();
    if ((box.right - box.left) * (box.bottom - box.top) < COVERS * view.width * view.height) throw form();
    const dots = await dotsOf(page, name);
    if (wire.faults > 0) throw refused('malformed');
    assertSides(dots.width, dots.height);
    return upright({ width: dots.width, height: dots.height, grey: greyDots(dots) }, heldBy(matrix, Math.max(box.right - box.left, box.bottom - box.top)));
  });
}
