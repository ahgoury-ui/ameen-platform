/** What the API says of a text that was read from pictures, and what a person says of its figures. */
import { at, type Json, type Row } from './definition.js';

export interface SpotShown {
  readonly page: number;
  readonly box: readonly [left: number, top: number, right: number, bottom: number];
}
export interface FigureShown extends SpotShown {
  readonly id: string;
  readonly text: string;
  readonly certainty: number;
  readonly confirmed: boolean;
}
export interface ScannedShown {
  readonly pages: readonly number[];
  readonly notRead: readonly number[];
  readonly open: number;
  readonly struck: number;
  /** Whether the pictures are here to be compared with. What came with a bundle has none. */
  readonly marked: boolean;
  readonly sizes: readonly { readonly page: number; readonly width: number; readonly height: number }[];
  readonly figures: readonly FigureShown[];
  readonly gaps: readonly SpotShown[];
}

const listAt = <T>(value: Json, path: string): readonly T[] => ((list) => (Array.isArray(list) ? (list as readonly T[]) : []))(at(value, path));
const countAt = (value: Json, path: string): number => ((count) => (typeof count === 'number' ? count : 0))(at(value, path));

export function scannedOf(answer: Json): ScannedShown | undefined {
  const scanned = at(answer, 'scanned');
  if (typeof scanned !== 'object' || scanned === null) return undefined;
  const marks = at(scanned, 'marks');
  return {
    pages: listAt(scanned, 'pages'), notRead: listAt(scanned, 'notRead'), open: countAt(scanned, 'open'), struck: countAt(scanned, 'struck'),
    marked: typeof marks === 'object' && marks !== null, sizes: listAt(scanned, 'marks.pages'), figures: listAt(scanned, 'marks.figures'), gaps: listAt(scanned, 'marks.gaps'),
  };
}

/** What a person found, by the number of the figure, with the figure as they saw it. */
export type Looked = Readonly<Record<string, { readonly text: string; readonly is: 'right' | 'wrong' }>>;
export const lookedOf = (typed: string): Looked => (typed === '' ? {} : (JSON.parse(typed) as Looked));

/** The body of the request: the figures of each kind, each with its text. */
export function comparedOf({ figures, ...rest }: Row): Row {
  const looked = Object.entries((figures ?? {}) as unknown as Looked);
  const those = (wanted: 'right' | 'wrong'): Row => Object.fromEntries(looked.filter(([, { is }]) => is === wanted).map(([id, { text }]) => [id, text]));
  return { ...rest, right: those('right'), wrong: those('wrong') };
}
