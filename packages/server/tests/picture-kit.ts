/** Readers that answer what a test says, in place of the two processes: what a picture holds is written as lines, `[figure]`, `?` for a word and `#` for a figure that was not read. */
import type { DocumentReader, PictureReader } from '@ameen/knowledge';

const SHOWN = { wide: 2, high: 1, shades: 'AA==' };

/** Cells of one row are apart by ` | `. */
export function scanOf(rows: readonly string[], certainty = 97): object {
  const lines = rows.flatMap((row, number) => row.split(' | ').map((cell, at) => {
    const parts = cell.split(' ').map((said, index) => {
      const place = { from: at * 400 + index * 30, to: at * 400 + index * 30 + 25 };
      if (said === '?' || said === '#') return { kind: 'unread', text: '', certainty: 40, figure: said === '#', ...place };
      const figure = /^\[(.*)\]$/.exec(said)?.[1];
      return { kind: figure === undefined ? 'word' : 'figure', text: figure ?? said, certainty, figure: figure !== undefined, ...place };
    });
    return { row: number, box: [at * 400, number * 40, at * 400 + 390, number * 40 + 30], rightToLeft: /\p{Script=Arabic}/u.test(cell), parts };
  }));
  return { width: 1000, height: 500, shown: SHOWN, lines };
}

export interface FakePictures extends PictureReader {
  /** What each page gives: rows, or the name of a refusal, or a fault. */
  readonly pages: Map<number, readonly string[] | string | Error>;
  readonly asked: { readonly tenant: string; readonly page: number }[];
  /** Called while a page is read. */
  during?: () => unknown;
}
export function fakePictures(pages: Readonly<Record<number, readonly string[] | string | Error>>, languages: PictureReader['languages'] = ['en']): FakePictures {
  const [known, asked]: [FakePictures['pages'], { tenant: string; page: number }[]] = [new Map(Object.entries(pages).map(([page, rows]) => [Number(page), rows])), []];
  const reader: FakePictures = {
    languages, pages: known, asked,
    async read({ tenantId }, _bytes, page = 1) {
      asked.push({ tenant: tenantId, page });
      await reader.during?.();
      const rows = known.get(page);
      if (rows instanceof Error) throw rows;
      return typeof rows === 'string' ? { refused: rows } : scanOf(rows ?? []);
    },
  };
  return reader;
}

/** A PDF of which some pages have text and others are pictures. */
export const fakePdf = (text: Readonly<Record<number, string>>, scans: readonly number[]): DocumentReader => ({
  read: async () => ({
    passages: Object.entries(text).map(([page, said]) => ({ heading: '', text: said, place: { kind: 'page', number: Number(page) } })), hiddenParts: 0, unreadStyles: 0, unseenCharacters: 0, pictures: scans.length, ...(scans.length > 0 ? { scans } : {}),
  }),
});
