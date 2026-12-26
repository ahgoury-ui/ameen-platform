/** Puts invented tables into files of each format, in the ways in which such files have them. */
import { arabic, line, pdf } from './make-pdf.js';
import { cell, docx, heading, para, pptx, run, shape, slideTable, xlsx } from './make-office.js';
import type { Dice, Document, Made, MadeRow } from './make-tables.js';

const spans = (one: { readonly across?: number; readonly down?: number }): string => `${(one.across ?? 1) > 1 ? ` colspan="${one.across}"` : ''}${(one.down ?? 1) > 1 ? ` rowspan="${one.down}"` : ''}`;
const isMarked = ({ heads }: Made, at: number): boolean => at < heads;

export function asHtml({ tables }: Document, dice: Dice): string {
  return tables.map((table) => {
    // Many pages leave out the empty cells at the end of a row.
    const [marks, short] = [dice.is(0.6), dice.is(0.3)];
    const rows = table.rows.map((row, at) => {
      const tag = marks && isMarked(table, at) ? 'th' : 'td';
      const last = short ? row.cells.findLastIndex((one) => !one || one.text !== '' || (one.down ?? 1) > 1) : row.cells.length;
      return `<tr>${row.cells.slice(0, last + 1).map((one) => (one ? `<${tag}${spans(one)}>${row.bold && tag === 'td' && one.text !== '' ? `<b>${one.text}</b>` : one.text}</${tag}>` : '')).join('')}</tr>`;
    });
    const [head, body] = [rows.slice(0, table.heads).join(''), rows.slice(table.heads).join('')];
    return `${table.heading === undefined ? '' : `<h2>${table.heading}</h2>`}<table>${marks && head !== '' && dice.is(0.5) ? `<thead>${head}</thead><tbody>${body}</tbody>` : head + body}</table>`;
  }).join('\n');
}

/** `dashes`: rows of Markdown, the names above a line of dashes; else rows of a CSV, where the first names the columns. */
export function asLines({ tables }: Document, dashes: boolean): string {
  return tables.map((table) => {
    const rows = table.rows.map((row, at) => {
      const cells = row.cells.map((one) => one?.text ?? '');
      return dashes ? `| ${cells.join(' | ')} |${isMarked(table, at) && at === table.heads - 1 ? `\n|${'---|'.repeat(cells.length)}` : ''}` : cells.join(';');
    });
    // Without a line between them, two tables are one.
    return [...(table.heading === undefined ? [] : [dashes ? `\n## ${table.heading}\n` : table.heading]), ...rows].join('\n');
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
        return cell(para(run(text, row.bold ? '<w:b/>' : '')), `${across > 1 ? `<w:gridSpan w:val="${across}"/>` : ''}${down > 1 ? '<w:vMerge w:val="restart"/>' : ''}${goesOn ? '<w:vMerge/>' : ''}`);
      });
      return `<w:tr>${marks && isMarked(table, at) ? '<w:trPr><w:tblHeader/></w:trPr>' : ''}${cells.join('')}</w:tr>`;
    });
    return `${table.heading === undefined ? '' : heading(table.heading)}<w:tbl><w:tblPr/>${rows.join('')}</w:tbl>${para(' ')}`;
  }).join(''));
}

const LOOKS = '<fonts><font/><font><b/></font></fonts><fills><fill/></fills><cellXfs><xf numFmtId="0" fontId="0" fillId="0"/><xf numFmtId="0" fontId="1" fillId="0"/></cellXfs>';
const letter = (column: number): string => String.fromCharCode(65 + column);
export function asExcel({ tables }: Document, dice: Dice): Uint8Array<ArrayBuffer> {
  const [rows, merges]: [(string | undefined)[][], string[]] = [[], []];
  const text = (said: string, bold: boolean): string => `<c r="@" t="inlineStr"${bold ? ' s="1"' : ''}><is><t>${said}</t></is></c>`;
  for (const [number, { heading: title, rows: all }] of tables.entries()) {
    const left = dice.is(0.2) ? 1 : 0;
    if (title !== undefined) rows.push([text(title, dice.is(0.7))], ...(dice.is(0.3) ? [[]] : []));
    for (const row of all) {
      const at = rows.length + 1;
      rows.push([...Array.from({ length: left }, () => undefined), ...row.cells.map((one) => (one && one.text !== '' ? text(one.text, row.bold) : undefined))]);
      for (const [column, one] of row.cells.entries()) if (one && ((one.across ?? 1) > 1 || (one.down ?? 1) > 1)) merges.push(`<mergeCell ref="${letter(left + column)}${at}:${letter(left + column + (one.across ?? 1) - 1)}${at + (one.down ?? 1) - 1}"/>`);
    }
    // Rows without names right below a table are, to see, rows of it.
    const next = tables[number + 1];
    for (let gap = dice.is(0.2) && next?.heads !== 0 ? 0 : 1 + dice.below(2); gap > 0; gap -= 1) rows.push([]);
  }
  return xlsx([{ name: 'Sheet1', rows, behind: merges.length === 0 ? '' : `<mergeCells>${merges.join('')}</mergeCells>` }], { styles: LOOKS });
}

export function asSlides({ tables }: Document, dice: Dice): Uint8Array<ArrayBuffer> {
  return pptx(tables.map((table) => {
    const rows = table.rows.map((row, at) => row.cells.map((one, column) => {
      const goesDown = (table.rows[at - 1]?.cells[column]?.down ?? 1) > 1;
      const says = one ? `${(one.across ?? 1) > 1 ? ` gridSpan="${one.across}"` : ''}${(one.down ?? 1) > 1 ? ` rowSpan="${one.down}"` : ''}` : goesDown ? ' vMerge="1"' : ' hMerge="1"';
      return `<a:tc${says}><a:txBody><a:p><a:r><a:t>${one?.text ?? ''}</a:t></a:r></a:p></a:txBody></a:tc>`;
    }));
    // What is no row of names is not said to be one.
    return { shapes: `${table.heading === undefined ? '' : shape({ text: table.heading, title: true, box: [0, 0, 9, 1] })}${slideTable(rows, table.heads > 0 && (table.plain || dice.is(0.8)) ? 'firstRow="1"' : '')}` };
  }));
}

/** ------- PDF ------- */
const wide = (text: string, size: number): number => [...text].reduce((sum, sign) => sum + (/[0-9]/.test(sign) ? 0.556 : /[A-Zmw%]/.test(sign) ? 0.75 : /[ilj.,:]/.test(sign) ? 0.27 : 0.53), 0) * size;
const box = (x: number, y: number, width: number, height: number): string => `${x} ${y} ${width} ${height} re f\n`;
type Lines = 'boxes' | 'rows' | 'head' | 'none';

export function asPdf({ tables }: Document, dice: Dice, script: 'latin' | 'arabic', plain: boolean): Uint8Array<ArrayBuffer> {
  const pages: string[] = [''];
  let y = 760;
  const write = (content: string): void => void (pages[pages.length - 1] += content);
  const turn = (): void => {
    pages.push('');
    y = 760;
  };
  for (const table of tables) {
    const [column, left, size] = [dice.is(0.5) ? 100 : 96, 50, plain ? 10 : dice.one([9, 10, 11])];
    const step = size * (plain ? 2 : dice.one([1.5, 2, 2.4]));
    const lines: Lines = dice.one(['boxes', 'rows', 'head', 'none']);
    const [numbers, names] = [dice.one(['left', 'right', 'middle'] as const), dice.one(['left', 'left', 'right', 'middle'] as const)];
    const right = left + column * table.wide;
    const put = (text: string, from: number, width: number, how: 'left' | 'right' | 'middle', bold: boolean): void => {
      if (text === '') return;
      if (script === 'arabic') {
        // The first column stands at the right.
        const [end, room] = [left + right - from - 4, width - 8 - ([...text].length * size) / 2];
        write(arabic(end - (how === 'left' ? 0 : how === 'right' ? room : room / 2), y, text, size, true, bold));
      } else write(line(from + 4 + (how === 'left' ? 0 : how === 'right' ? width - 8 - wide(text, size) : (width - 8 - wide(text, size)) / 2), y, text, size, bold));
    };
    const over = (from: number, to: number, at: number): void => write(box(script === 'arabic' ? left + right - to : from, at, to - from, 0.5));
    const upright = (at: number, from: number, to: number): void => write(box(script === 'arabic' ? left + right - at : at, to, 0.5, from - to));
    const show = (row: MadeRow, at: number, all: readonly MadeRow[]): void => {
      const [top, bottom] = [y + size * 0.95, y + size * 0.95 - step];
      const isWhole = row.kind === 'section';
      const goesOn = (place: number): boolean => row.cells[place] === undefined && (all[at - 1]?.cells[place]?.down ?? 1) > 1;
      for (const [place, one] of row.cells.entries()) {
        const from = left + place * column;
        const across = one?.across ?? 1;
        if (one) put(one.text, from, column * across, place === 0 || isWhole ? 'left' : row.kind === 'names' ? (across > 1 ? 'middle' : names) : numbers, row.bold);
        if (lines === 'boxes' && (one || goesOn(place))) {
          upright(from, top, bottom);
          if ((one?.down ?? 1) < 2) over(from, from + column * across, bottom);
          if (at === 0) over(from, from + column * across, top);
        }
      }
      if (lines === 'boxes') upright(right, top, bottom);
      else if (lines === 'rows' || (lines === 'head' && row.kind === 'names' && all[at + 1]?.kind !== 'names')) over(left, right, bottom + 0.1 * size);
      y -= step;
    };
    if (y < 200 || dice.is(0.1)) turn();
    if (table.heading !== undefined) {
      y -= 12;
      const [large, bold] = [plain ? 16 : dice.one([size, 14, 16]), dice.is(0.8)];
      write(script === 'arabic' ? arabic(right, y, table.heading, large, true, bold) : line(left, y, table.heading, large, bold));
      y -= large * (plain ? 2 : dice.one([1.5, 2, 3]));
    }
    const [breaks, again] = [plain ? 0 : dice.is(0.2) ? table.heads + 1 + dice.below(2) : 0, dice.is(0.5)];
    for (const [at, row] of table.rows.entries()) {
      if (((breaks > 0 && at === breaks) || y < 60) && table.rows[at - 1]?.kind !== 'names') {
        turn();
        // They are repeated only while they are still those of the rows that come.
        if (again && !table.rows.slice(table.heads, at).some(({ kind }) => kind === 'names')) for (const [one, head] of table.rows.slice(0, table.heads).entries()) show(head, one, table.rows);
      }
      show(row, at, table.rows);
    }
    // Two tables may stand as near as two rows.
    y -= plain ? 3 * size : dice.one([0, size, 2 * size, 4 * size]);
  }
  return pdf(pages);
}
