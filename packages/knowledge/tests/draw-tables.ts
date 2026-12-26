/** Puts invented tables into files of each format, in the ways in which such files have them. */
import { arabic, line, pdf } from './make-pdf.js';
import { cell, docx, heading, listed, para, pptx, run, shape, slideTable, xlsx } from './make-office.js';
import type { Cell, Dice, Document, Made, MadeRow } from './make-tables.js';

const spans = (one: { readonly across?: number; readonly down?: number }): string => `${(one.across ?? 1) > 1 ? ` colspan="${one.across}"` : ''}${(one.down ?? 1) > 1 ? ` rowspan="${one.down}"` : ''}`;
const isSeen = ({ kind }: MadeRow): boolean => kind !== 'hidden';
/** The words of a cell in their lines. */
const lines = ({ text, wrapped }: Cell, between: string): string => (wrapped ? text.split(' ').join(between) : text);
const isMarked = ({ heads }: Made, at: number): boolean => at < heads;

export function asHtml({ tables }: Document, dice: Dice): string {
  return tables.map((table) => {
    // Many pages leave out the empty cells at the end of a row.
    const [marks, short] = [dice.is(0.6), dice.is(0.3)];
    const rows = table.rows.map((row, at) => {
      const tag = marks && isMarked(table, at) ? 'th' : 'td';
      const say = (one: Cell): string => `${row.bold && tag === 'td' && one.text !== '' ? `<b>${lines(one, '<br>')}</b>` : lines(one, '<br>')}${one.mark ? '<sup>1</sup>' : ''}`;
      const last = short ? row.cells.findLastIndex((one) => !one || one.text !== '' || (one.down ?? 1) > 1) : row.cells.length;
      return `<tr${row.kind === 'hidden' ? ' hidden' : ''}>${row.cells.slice(0, last + 1).map((one) => (one ? `<${tag}${spans(one)}>${say(one)}</${tag}>` : '')).join('')}</tr>`;
    });
    const [head, body] = [rows.slice(0, table.heads).join(''), rows.slice(table.heads).join('')];
    return `${table.heading === undefined ? '' : `<h2>${table.heading}</h2>`}${table.note === undefined ? '' : `<p>${table.note}</p>`}<table>${marks && head !== '' && dice.is(0.5) ? `<thead>${head}</thead><tbody>${body}</tbody>` : head + body}</table>`;
  }).join('\n');
}

/** `dashes`: rows of Markdown, the names above a line of dashes; else rows of a CSV, where the first names the columns. */
export function asLines({ tables }: Document, dashes: boolean): string {
  return tables.map((table) => {
    const rows = table.rows.filter(isSeen).map((row, at) => {
      const cells = row.cells.map((one) => one?.text ?? '');
      return dashes ? `| ${cells.join(' | ')} |${isMarked(table, at) && at === table.heads - 1 ? `\n|${'---|'.repeat(cells.length)}` : ''}` : cells.join(';');
    });
    // Without a line between them, two tables are one.
    return [...(table.heading === undefined ? [] : [dashes ? `\n## ${table.heading}\n` : table.heading]), ...(table.note === undefined ? [] : [table.note, '']), ...rows].join('\n');
  }).join('\n\n');
}

export function asWord({ tables }: Document, dice: Dice): Uint8Array<ArrayBuffer> {
  return docx(tables.map((table) => {
    const marks = dice.is(0.5);
    const rows = table.rows.map((row, at) => {
      const above = table.rows[at - 1];
      const cells = row.cells.map((one, column) => {
        const goesOn = one === undefined && (above?.cells[column]?.down ?? 1) > 1;
        if (!one && !goesOn) return '';
        const { text, across = 1, down = 1 } = one ?? { text: '' };
        const look = `${row.bold ? '<w:b/>' : ''}${row.kind === 'hidden' ? '<w:vanish/>' : ''}`;
        const said = (one?.wrapped ? text.split(' ') : [text]).map((part) => para(`${run(part, look)}${one?.mark ? run('1', '<w:vertAlign w:val="superscript"/>') : ''}`)).join('');
        return cell(said, `${across > 1 ? `<w:gridSpan w:val="${across}"/>` : ''}${down > 1 ? '<w:vMerge w:val="restart"/>' : ''}${goesOn ? '<w:vMerge/>' : ''}`);
      });
      return `<w:tr>${marks && isMarked(table, at) ? '<w:trPr><w:tblHeader/></w:trPr>' : ''}${cells.join('')}</w:tr>`;
    });
    return `${table.heading === undefined ? '' : heading(table.heading)}${table.note === undefined ? '' : para(table.note)}<w:tbl><w:tblPr/>${rows.join('')}</w:tbl>${para(' ')}`;
  }).join(''));
}

const FORMATS = ['General', '0.00%', '#,##0', '"SAR" 0', '"SAR" #,##0', '0 "days"', '0'];
const LOOKS = `<numFmts>${FORMATS.map((format, at) => `<numFmt numFmtId="${200 + at}" formatCode="${format.replaceAll('"', '&quot;')}"/>`).join('')}</numFmts><fonts><font/><font><b/></font></fonts><fills><fill/></fills><cellXfs>${[0, 1].map((font) => FORMATS.map((_, at) => `<xf numFmtId="${at === 0 ? 0 : 200 + at}" fontId="${font}" fillId="0"/>`).join('')).join('')}</cellXfs>`;
const letter = (column: number): string => String.fromCharCode(65 + column);
/** The format in which a number is seen as this text. */
const formatOf = (text: string): number => (/%$/.test(text) ? 1 : /^SAR \d+$/.test(text) ? 3 : /^SAR/.test(text) ? 4 : /days$/.test(text) ? 5 : /,/.test(text) ? 2 : 6);

export function asExcel({ tables }: Document, dice: Dice): Uint8Array<ArrayBuffer> {
  const [rows, merges, says, marked]: [(string | undefined)[][], string[], Record<number, string>, string[]] = [[], [], {}, []];
  // A column within the tables that nobody sees.
  const gone = dice.is(0.15) ? 1 + dice.below(3) : -1;
  const from = (column: number): number => (gone >= 0 && column >= gone ? column + 1 : column);
  const text = ({ text: said, mark, wrapped }: Cell, bold: boolean, asNumber: boolean): string => {
    const style = (bold ? FORMATS.length : 0) + (asNumber ? formatOf(said) : 0);
    if (asNumber) return `<c r="@" s="${style}"><v>${Number(said.replace(/[^0-9.]/g, '')) / (said.endsWith('%') ? 100 : 1)}</v></c>`;
    const shown = lines({ text: said, wrapped: wrapped === true }, '\n');
    return `<c r="@" t="inlineStr" s="${style}"><is>${mark ? `<r><t>${shown}</t></r><r><rPr><vertAlign val="superscript"/></rPr><t>1</t></r>` : `<t>${shown}</t>`}</is></c>`;
  };
  const write = (table: Made, top: number, left: number): void => {
    // "Format as Table": it has one row of names, and no cell goes over others.
    const [last, isTable] = [table.rows.at(-1), table.heads === 1 && table.rows.every(({ kind, cells }, at) => (kind === 'names') === (at === 0) && !['section', 'title'].includes(kind) && cells.every((one) => one && (one.across ?? 1) === 1 && (at > 0 || one.text !== '')))];
    if (isTable && dice.is(0.4)) marked.push(`ref="${letter(from(left))}${top + 1}:${letter(from(left + table.wide - 1))}${top + table.rows.length}"${last?.kind === 'total' ? ' totalsRowCount="1"' : ''}`);
    for (const [index, row] of table.rows.entries()) {
      const at = top + index;
      const into = (rows[at] ??= []);
      if (row.kind === 'hidden') says[at + 1] = 'hidden="1"';
      for (const [column, one] of row.cells.entries()) {
        const place = from(left + column);
        if (one && one.text !== '') into[place] = text(one, row.bold, one.mark !== true && /^(?:SAR )?\d[\d.,]*(?:%| days)?$/.test(one.text) && dice.is(0.5));
        if (one && ((one.across ?? 1) > 1 || (one.down ?? 1) > 1)) merges.push(`<mergeCell ref="${letter(place)}${at + 1}:${letter(from(left + column + (one.across ?? 1) - 1))}${at + (one.down ?? 1)}"/>`);
      }
    }
  };
  for (const [number, table] of tables.entries()) {
    if (table.beside) continue;
    const left = dice.is(0.2) ? 1 : 0;
    if (table.heading !== undefined) rows.push([text({ text: table.heading }, dice.is(0.7), false)], ...(dice.is(0.3) ? [[]] : []));
    if (table.note !== undefined) rows.push([text({ text: table.note }, false, false)], []);
    const top = rows.length;
    write(table, top, left);
    let next = tables[number + 1];
    if (next?.beside) {
      write(next, top, left + table.wide + 1 + dice.below(2));
      next = tables[number + 2];
    }
    // Rows without names right below a table are, to see, rows of it.
    for (let gap = dice.is(0.2) && next?.heads !== 0 ? 0 : 1 + dice.below(2); gap > 0; gap -= 1) rows.push([]);
  }
  if (gone >= 0) for (const row of rows) if (row.length > gone) row[gone] = text({ text: '7777777' }, false, false);
  const { behind, more } = listed(marked);
  return xlsx([{ name: 'Sheet1', rows: rows.map((row) => Array.from(row)), rowSays: says, before: gone < 0 ? '' : `<cols><col min="${gone + 1}" max="${gone + 1}" width="9" hidden="1"/></cols>`, behind: `${merges.length === 0 ? '' : `<mergeCells>${merges.join('')}</mergeCells>`}${behind}` }], { styles: LOOKS, more });
}

export function asSlides({ tables }: Document, dice: Dice): Uint8Array<ArrayBuffer> {
  return pptx(tables.map((table) => {
    const seen = table.rows.filter(isSeen);
    const rows = seen.map((row, at) => row.cells.map((one, column) => {
      const goesDown = (seen[at - 1]?.cells[column]?.down ?? 1) > 1;
      const says = one ? `${(one.across ?? 1) > 1 ? ` gridSpan="${one.across}"` : ''}${(one.down ?? 1) > 1 ? ` rowSpan="${one.down}"` : ''}` : goesDown ? ' vMerge="1"' : ' hMerge="1"';
      const say = (text: string): string => `<a:p><a:r><a:rPr${row.bold ? ' b="1"' : ''}/><a:t>${text}</a:t></a:r>${one?.mark ? '<a:r><a:rPr baseline="30000"/><a:t>1</a:t></a:r>' : ''}</a:p>`;
      return `<a:tc${says}><a:txBody>${(one?.wrapped ? one.text.split(' ') : [one?.text ?? '']).map(say).join('')}</a:txBody></a:tc>`;
    }));
    // What is no row of names is not said to be one.
    return { shapes: `${table.heading === undefined ? '' : shape({ text: table.heading, title: true, box: [0, 0, 9, 1] })}${table.note === undefined ? '' : shape({ text: table.note, box: [0, 1, 9, 1] })}${slideTable(rows, table.heads > 0 && (table.plain || dice.is(0.8)) ? 'firstRow="1"' : '')}` };
  }));
}

/** ------- PDF ------- */
/** How wide the letters of the font of these pages are, in thousandths of its size. */
const WIDTHS: Readonly<Record<number, string>> = { 222: 'ijl', 278: ' .,:ftI', 333: 'r', 500: 'ckvsxyzJ', 611: 'FT', 667: 'ABEKPSV', 722: 'wCDHNRU', 778: 'GO', 833: 'mM', 889: '%', 944: 'W' };
const widthOf = new Map(Object.entries(WIDTHS).flatMap(([width, signs]) => [...signs].map((sign) => [sign, Number(width) / 1000] as const)));
const wide = (text: string, size: number): number => [...text].reduce((sum, sign) => sum + (widthOf.get(sign) ?? 0.556), 0) * size;
const box = (x: number, y: number, width: number, height: number): string => `${x} ${y} ${width} ${height} re f\n`;
type Lines = 'boxes' | 'rows' | 'head' | 'none';

/** How the rows of one table stand on a page. */
interface Way {
  readonly column: number;
  readonly left: number;
  readonly size: number;
  readonly lines: Lines;
  readonly numbers: 'left' | 'right' | 'middle';
  readonly names: 'left' | 'right' | 'middle';
  readonly script: 'latin' | 'arabic';
  readonly write: (content: string) => void;
}

/** One row, its text at `y` and the next one `step` below. */
function drawRow({ column, left, size, lines: around, numbers, names, script, write }: Way, { rows, wide: columns }: Made, at: number, y: number, step: number): void {
  const row = rows[at] as MadeRow;
  const right = left + column * columns;
  const put = (text: string, from: number, width: number, how: 'left' | 'right' | 'middle', mark: boolean, down = 0): void => {
    if (text === '') return;
    if (script === 'arabic') {
      // The first column stands at the right.
      const [end, room] = [left + right - from - 4, width - 8 - ([...text].length * size) / 2];
      write(arabic(end - (how === 'left' ? 0 : how === 'right' ? room : room / 2), y - down, text, size, true, row.bold));
      return;
    }
    const x = from + 4 + (how === 'left' ? 0 : how === 'right' ? width - 8 - wide(text, size) : (width - 8 - wide(text, size)) / 2);
    write(line(x, y - down, text, size, row.bold));
    if (mark) write(line(x + wide(text, size), y + size * 0.35, '1', size * 0.6, row.bold));
  };
  const over = (from: number, to: number, height: number): void => write(box(script === 'arabic' ? left + right - to : from, height, to - from, 0.5));
  const upright = (place: number, from: number, to: number): void => write(box(script === 'arabic' ? left + right - place : place, to, 0.5, from - to));
  const [top, bottom] = [y + size * 0.95, y + size * 0.95 - step];
  const goesOn = (place: number): boolean => row.cells[place] === undefined && (rows[at - 1]?.cells[place]?.down ?? 1) > 1;
  for (const [place, one] of row.cells.entries()) {
    // What is of another table stands over the line between two columns.
    const from = left + (place + (row.kind === 'crooked' && place === 1 && row.cells[0]?.near === undefined ? 0.5 : 0)) * column;
    const across = one?.across ?? 1;
    const how = place === 0 || row.kind === 'section' ? 'left' : row.kind === 'crooked' && place === 1 && row.cells[0]?.near === undefined ? 'middle' : row.kind === 'names' ? (across > 1 ? 'middle' : names) : numbers;
    if (one) for (const [index, part] of (one.wrapped ? one.text.split(' ') : [one.text]).entries()) put(part, from, column * across, how, one.mark === true, index * size * 1.15);
    if (one?.near !== undefined) put(one.near, from + (script === 'arabic' ? [...one.text].length * size * 0.5 : wide(one.text, size)) + 0.8 * size, column, 'left', false);
    if (around === 'boxes' && row.kind !== 'crooked' && (one || goesOn(place))) {
      upright(from, top, bottom);
      if ((one?.down ?? 1) < 2) over(from, from + column * across, bottom);
      if (at === 0) over(from, from + column * across, top);
    }
  }
  if (row.kind === 'crooked') return;
  if (around === 'boxes') upright(right, top, bottom);
  else if (around === 'rows' || (around === 'head' && row.kind === 'names' && rows[at + 1]?.kind !== 'names')) over(left, right, bottom + 0.1 * size);
}

export function asPdf({ tables: all }: Document, dice: Dice, script: 'latin' | 'arabic', plain: boolean): Uint8Array<ArrayBuffer> {
  const pages: string[] = [''];
  let y = 760;
  const write = (content: string): void => void (pages[pages.length - 1] += content);
  const turn = (): void => {
    pages.push('');
    y = 760;
  };
  const tables = all.map((table) => ({ ...table, rows: table.rows.filter(isSeen) }));
  for (const [number, table] of tables.entries()) {
    if (table.beside) continue;
    const beside = tables[number + 1]?.beside ? tables[number + 1] : undefined;
    const [column, left, size] = [beside ? 84 : dice.is(0.5) ? 100 : 96, 50, plain ? 10 : dice.one([9, 10, 11])];
    const step = size * (plain ? 2 : dice.one([1.5, 2, 2.4]));
    const isCrooked = table.rows.some(({ kind }) => kind === 'crooked');
    const way: Way = { column, left, size, script, write, lines: dice.one(['boxes', 'rows', 'head', 'none']), numbers: isCrooked ? 'right' : dice.one(['left', 'right', 'middle'] as const), names: isCrooked ? 'left' : dice.one(['left', 'left', 'right', 'middle'] as const) };
    const right = left + column * table.wide;
    // What stands right above or below two tables side by side could be a part of them.
    if (beside || tables[number - 1]?.beside) y -= 6 * size;
    if (y < 200 || dice.is(0.1)) turn();
    if (table.heading !== undefined) {
      y -= 12;
      const [large, bold] = [plain ? 16 : dice.one([size, 14, 16]), dice.is(0.8)];
      write(script === 'arabic' ? arabic(right, y, table.heading, large, true, bold) : line(left, y, table.heading, large, bold));
      y -= large * (plain ? 2 : dice.one([1.5, 2, 3]));
    }
    if (table.note !== undefined) {
      write(script === 'arabic' ? arabic(right, y, table.note, size) : line(left, y, table.note, size));
      y -= size * dice.one([2, 3]);
    }
    const [breaks, again] = [plain ? 0 : dice.is(0.2) ? table.heads + 1 + dice.below(2) : 0, dice.is(0.5)];
    // In Arabic the second one stands at the left of the first.
    const [main, second] = script === 'arabic' && beside ? [{ ...way, left: left + beside.wide * column + 24 }, way] : [way, { ...way, left: right + 24 }];
    for (let at = 0; at < Math.max(table.rows.length, beside?.rows.length ?? 0); at += 1) {
      if (((breaks > 0 && at === breaks) || y < 60) && table.rows[at - 1]?.kind !== 'names') {
        turn();
        // They are repeated only while they are still those of the rows that come.
        if (again && !beside && !table.rows.slice(table.heads, at).some(({ kind }) => kind === 'names')) for (let head = 0; head < table.heads; head += 1, y -= step) drawRow(way, table, head, y, step);
      }
      const high = Math.max(step, [table, beside].some((one) => one?.rows[at]?.cells.some((cell) => cell?.wrapped)) ? size * 3 : 0);
      if (at < table.rows.length) drawRow(main, table, at, y, high);
      if (beside && at < beside.rows.length) drawRow(second, beside, at, y, high);
      y -= high;
    }
    // Two tables may stand as near as two rows.
    y -= plain ? 3 * size : dice.one([0, size, 2 * size, 4 * size]);
  }
  return pdf(pages);
}
