/** Reads one picture: finds its lines, has both readers look at each, and tells what is certain. */
import { refused } from '../reading/refused.js';
import { judge, type LineRead, type LineSeen } from './judge.js';
import { readJpeg } from './jpeg.js';
import { cutLine, findLines, heightOf, lengthOf, pointAt, type Line } from './lines.js';
import { markFinder } from './marks.js';
import { loadModel, signsOf } from './models.js';
import { pictureFormatOf, type Picture } from './picture.js';
import { readPng } from './png.js';
import { loadRuntime } from './runtime.js';
import { signReader, type Sign, type SignReader } from './signs.js';

export const PICTURE_LANGUAGES = Object.freeze(['en', 'ar'] as const);
export type PictureLanguage = (typeof PICTURE_LANGUAGES)[number];

/** A line with its place in dots of the picture as a person sees it. */
export interface ScannedLine extends LineRead {
  readonly box: readonly [left: number, top: number, right: number, bottom: number];
}
export interface Scan {
  readonly width: number;
  readonly height: number;
  readonly lines: readonly ScannedLine[];
}

/** More lines than any page has. */
export const MOST_LINES = 1500;
/** Pieces of a line are shown a little wider, or two thin digits that are alike run into one. */
const WIDER = 1.4;

export const pictureOf = async (bytes: Uint8Array): Promise<Picture> => (pictureFormatOf(bytes) === 'png' ? readPng(bytes) : readJpeg(bytes));

/** What a reader sees in the pieces of a line, one after the other. Between two pieces there is a gap. */
async function inPieces(reader: SignReader, picture: Picture, pieces: readonly Line[]): Promise<readonly Sign[]> {
  const all: Sign[] = [];
  for (const piece of pieces) {
    if (all.length > 0) all.push({ sign: ' ', certainty: 100, x: 0, y: 0 });
    all.push(...await reader(picture, piece, WIDER));
  }
  return all;
}

const withMarks = (picture: Picture, line: Line, seen: LineSeen): LineSeen => ({ ...seen, hasMarkBefore: markFinder(picture, line, [seen.latin, seen.arabic]) });

async function seeLine(picture: Picture, line: Line, latin: SignReader, arabic: SignReader): Promise<LineSeen> {
  const [from] = pointAt(line, line.from);
  const [to] = pointAt(line, line.to);
  const place = { height: heightOf(line), y: line.y, from, to };
  const whole = await arabic(picture, line, 1);
  if (!whole.some(({ sign }) => /\p{Script=Arabic}/u.test(sign))) return withMarks(picture, line, { ...place, latin: await latin(picture, line, 1), arabic: whole });
  const pieces = cutLine(picture, line);
  return withMarks(picture, line, { ...place, latin: await inPieces(latin, picture, pieces), arabic: await inPieces(arabic, picture, pieces) });
}

function boxOf(line: Line, { width, height }: Picture): ScannedLine['box'] {
  const corners = ([[line.from, line.above], [line.from, line.below], [line.to, line.above], [line.to, line.below]] as const).map(([along, across]) => pointAt(line, along, across));
  const [xs, ys] = [corners.map(([x]) => x), corners.map(([, y]) => y)];
  const within = (value: number, most: number): number => Math.min(most, Math.max(0, Math.round(value)));
  return [within(Math.min(...xs), width), within(Math.min(...ys), height), within(Math.max(...xs), width), within(Math.max(...ys), height)];
}

/** A picture that is blurred or stands on its head gives signs nobody wrote. Figures do not count here: each of them is shown as unread by itself. */
function assertClear(lines: readonly LineRead[], arabic: boolean): void {
  const parts = lines.flatMap((line) => line.parts);
  if (parts.length === 0) throw refused('no_text');
  if (!arabic && lines.filter(({ rightToLeft }) => rightToLeft).length * 2 > lines.length) throw refused('picture_language');
  const words = parts.filter(({ figure }) => !figure);
  if (words.filter(({ kind }) => kind === 'unread').length * 2 > words.length) throw refused('picture_unclear');
}

export async function scan(picture: Picture, languages: readonly PictureLanguage[], models: string): Promise<Scan> {
  // All files are looked at before the first one is used.
  const [finder, latin, latinSigns, arabic, arabicSigns] = (['lines', 'latin', 'latinSigns', 'arabic', 'arabicSigns'] as const).map((name) => loadModel(models, name)) as [Uint8Array, Uint8Array, Uint8Array, Uint8Array, Uint8Array];
  const signs = (bytes: Uint8Array): readonly string[] => signsOf(new TextDecoder().decode(bytes));
  const found = await findLines(picture, await loadRuntime(finder));
  if (found.length === 0) throw refused('no_text');
  if (found.length > MOST_LINES) throw refused('picture_unclear');
  if (found.filter((line) => heightOf(line) > 1.5 * lengthOf(line)).length > found.filter((line) => lengthOf(line) > 1.5 * heightOf(line)).length) throw refused('picture_turned');
  const readers = [signReader(await loadRuntime(latin), signs(latinSigns)), signReader(await loadRuntime(arabic), signs(arabicSigns))] as const;
  const seen: LineSeen[] = [];
  for (const line of found) seen.push(await seeLine(picture, line, ...readers));
  const read = judge(seen, languages.includes('ar'));
  assertClear(read, languages.includes('ar'));
  const rounded = (line: LineRead): LineRead => ({ ...line, parts: line.parts.map((part) => ({ ...part, certainty: Math.floor(part.certainty), from: Math.round(part.from), to: Math.round(part.to) })) });
  return { width: picture.width, height: picture.height, lines: read.map((line, at) => ({ box: boxOf(found[at] as Line, picture), ...rounded(line) })).filter(({ parts }) => parts.length > 0) };
}
