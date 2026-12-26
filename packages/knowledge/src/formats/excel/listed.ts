/** The tables a sheet knows as such: Excel says of each where it ends and which of its rows names the columns. */
import { refused } from '../../reading/refused.js';
import type { OfficeFile } from '../packed/package.js';
import { walk } from '../packed/xml.js';
import { placeOf } from './sheet.js';

/** A table the file knows as one ("Format as Table"): where it stands, and how many of its rows are names and totals. */
export interface Listed {
  readonly top: number;
  readonly bottom: number;
  readonly left: number;
  readonly right: number;
  readonly headers: number;
  readonly totals: number;
}
const MOST_TABLES = 200;

/** The tables of a sheet, from above to below. */
export function tablesOf(file: OfficeFile, sheet: string): readonly Listed[] {
  const found: Listed[] = [];
  for (const { type, part } of file.relations(sheet).values()) {
    if (type !== 'table') continue;
    walk(file.need(part), {
      open(name, given) {
        if (name !== 'x:table') return;
        const [from = '', to = from] = (given.get('ref') ?? '').split(':');
        const [[left, top], [right, bottom]] = [placeOf(from), placeOf(to)];
        const [headers, totals] = [Number(given.get('headerRowCount') ?? 1), Number(given.get('totalsRowCount') ?? 0)];
        const isSound = [headers, totals].every((count) => count === 0 || count === 1) && right >= left && bottom >= top;
        // Two of them never lie over each other.
        if (!isSound || found.length >= MOST_TABLES || found.some((other) => left <= other.right && right >= other.left && top <= other.bottom && bottom >= other.top)) throw refused('malformed');
        found.push({ top, bottom, left, right, headers, totals });
      },
      close: () => undefined,
    });
  }
  return found.sort((a, b) => a.top - b.top || a.left - b.left);
}
