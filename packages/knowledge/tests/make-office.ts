/** Makes small Office files with invented content, for tests: the packing is written here byte by byte, so that a test can write it wrongly. */
import { crc32, deflateRawSync } from 'node:zlib';

export interface Part {
  readonly name: string;
  readonly content: string | Uint8Array;
  /** What the lists say in place of what is true. */
  readonly says?: { readonly size?: number; readonly crc?: number; readonly flags?: number; readonly method?: number; readonly at?: number; readonly nameInside?: string };
}

export function zip(parts: readonly Part[], end: { readonly count?: number; readonly behind?: string } = {}): Uint8Array<ArrayBuffer> {
  const [files, list]: [Buffer[], Buffer[]] = [[], []];
  let at = 0;
  for (const { name, content, says = {} } of parts) {
    const raw = Buffer.from(content as string);
    const packed = deflateRawSync(raw);
    const method = says.method ?? 8;
    const body = method === 0 ? raw : packed;
    const inside = Buffer.from(says.nameInside ?? name);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt16LE(20, 4);
    head.writeUInt16LE(says.flags ?? 0, 6);
    head.writeUInt16LE(method, 8);
    head.writeUInt32LE(says.crc ?? crc32(raw), 14);
    head.writeUInt32LE(body.length, 18);
    head.writeUInt32LE(says.size ?? raw.length, 22);
    head.writeUInt16LE(inside.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    head.copy(entry, 6, 4, 26);
    entry.writeUInt16LE(Buffer.from(name).length, 28);
    entry.writeUInt32LE(says.at ?? at, 42);
    files.push(head, inside, body);
    list.push(entry, Buffer.from(name));
    at += 30 + inside.length + body.length;
  }
  const all = Buffer.concat(list);
  const last = Buffer.alloc(22);
  last.writeUInt32LE(0x06054b50, 0);
  last.writeUInt16LE(end.count ?? parts.length, 8);
  last.writeUInt16LE(end.count ?? parts.length, 10);
  last.writeUInt32LE(all.length, 12);
  last.writeUInt32LE(at, 16);
  return new Uint8Array(Buffer.concat([...files, all, last, Buffer.from(end.behind ?? '')]));
}

const OFFICE = 'http://schemas.openxmlformats.org';
const RELATION = `${OFFICE}/officeDocument/2006/relationships`;
export const NS = `xmlns:w="${OFFICE}/wordprocessingml/2006/main" xmlns:r="${RELATION}" xmlns:a="${OFFICE}/drawingml/2006/main" xmlns:p="${OFFICE}/presentationml/2006/main" xmlns:m="${OFFICE}/officeDocument/2006/math" xmlns:mc="${OFFICE}/markup-compatibility/2006" xmlns:wp="${OFFICE}/drawingml/2006/wordprocessingDrawing" xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"`;
export const relations = (list: readonly (readonly [id: string, type: string, target: string, external?: boolean])[]): string =>
  `<Relationships xmlns="${OFFICE}/package/2006/relationships">${list.map(([id, type, target, external]) => `<Relationship Id="${id}" Type="${RELATION}/${type}" Target="${target}"${external ? ' TargetMode="External"' : ''}/>`).join('')}</Relationships>`;
export const escaped = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

function office(kind: 'wordprocessingml.document' | 'spreadsheetml.sheet' | 'presentationml.presentation', main: string, parts: readonly Part[], more: readonly Part[]): Uint8Array<ArrayBuffer> {
  const own: Part[] = [
    { name: '[Content_Types].xml', content: `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="${OFFICE}/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Override PartName="/${main}" ContentType="application/vnd.openxmlformats-officedocument.${kind}.main+xml"/></Types>` },
    { name: '_rels/.rels', content: relations([['rId1', 'officeDocument', main]]) },
    ...parts,
  ];
  // What a test gives stands in place of what is usual.
  const names = new Set(more.map(({ name }) => name));
  return zip([...own.filter(({ name }) => !names.has(name)), ...more]);
}

/** ------- Word ------- */
export const run = (text: string, look = ''): string => `<w:r>${look === '' ? '' : `<w:rPr>${look}</w:rPr>`}<w:t xml:space="preserve">${escaped(text)}</w:t></w:r>`;
export const para = (inside: string, look = ''): string => `<w:p>${look === '' ? '' : `<w:pPr>${look}</w:pPr>`}${inside.startsWith('<') ? inside : run(inside)}</w:p>`;
export const heading = (text: string, level = 1): string => para(run(text), `<w:pStyle w:val="Heading${level}"/>`);
export const item = (text: string, depth = 0, list = 1): string => para(run(text), `<w:numPr><w:ilvl w:val="${depth}"/><w:numId w:val="${list}"/></w:numPr>`);
export const cell = (inside: string, look = ''): string => `<w:tc><w:tcPr>${look}</w:tcPr>${inside.startsWith('<') ? inside : para(inside)}</w:tc>`;
export const table = (rows: readonly (readonly string[])[], look = ''): string => `<w:tbl><w:tblPr>${look}</w:tblPr>${rows.map((cells) => `<w:tr>${cells.map((one) => (one.startsWith('<w:tc>') || one.startsWith('<w:trPr>') ? one : cell(one))).join('')}</w:tr>`).join('')}</w:tbl>`;

const STYLES = `<w:styles ${NS}><w:docDefaults><w:rPrDefault><w:rPr><w:sz w:val="22"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>${[1, 2, 3].map((level) => `<w:style w:type="paragraph" w:styleId="Heading${level}"><w:name w:val="heading ${level}"/><w:basedOn w:val="Normal"/><w:pPr><w:outlineLvl w:val="${level - 1}"/></w:pPr></w:style>`).join('')}<w:style w:type="character" w:styleId="Secret"><w:name w:val="Secret"/><w:rPr><w:vanish/></w:rPr></w:style></w:styles>`;
const NUMBERS = `<w:numbering ${NS}><w:abstractNum w:abstractNumId="7"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/></w:lvl><w:lvl w:ilvl="1"><w:numFmt w:val="bullet"/><w:lvlText w:val="o"/></w:lvl></w:abstractNum><w:abstractNum w:abstractNumId="8"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="Article %1."/></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="7"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="8"/></w:num></w:numbering>`;

export function docx(body: string, more: readonly Part[] = [], links: Parameters<typeof relations>[0] = []): Uint8Array<ArrayBuffer> {
  return office('wordprocessingml.document', 'word/document.xml', [
    { name: 'word/document.xml', content: `<w:document ${NS}><w:body>${body}</w:body></w:document>` },
    { name: 'word/_rels/document.xml.rels', content: relations([['rId1', 'styles', 'styles.xml'], ['rId2', 'numbering', 'numbering.xml'], ...links]) },
    { name: 'word/styles.xml', content: STYLES },
    { name: 'word/numbering.xml', content: NUMBERS },
  ], more);
}

/** ------- Excel ------- */
export interface SheetMade {
  readonly name: string;
  /** Rows of cells: a text, a number, or a cell as it stands in a file, with `@` for its place. */
  readonly rows?: readonly (readonly (string | number | undefined)[])[];
  /** All of the sheet, in place of its rows. */
  readonly xml?: string;
  readonly state?: string;
  /** Before and behind the rows. */
  readonly before?: string;
  readonly behind?: string;
  /** What the tag of a row says as well, by its number from 1. */
  readonly rowSays?: Readonly<Record<number, string>>;
}

export const columnName = (index: number): string => (index < 26 ? '' : columnName(Math.floor(index / 26) - 1)) + String.fromCharCode(65 + (index % 26));
/** A number in a format of the list below, from 1. */
export const formatted = (value: number, format: number): string => `<c r="@" s="${format}"><v>${value}</v></c>`;
/** A text in bold letters, in a book with so many formats of its own. */
export const bolded = (text: string, formats = 0): string => `<c r="@" s="${formats + 1}" t="inlineStr"><is><t>${escaped(text)}</t></is></c>`;
const SHEET = `xmlns="${OFFICE}/spreadsheetml/2006/main" xmlns:r="${RELATION}"`;

/** Tables that Excel knows as such ("Format as Table"), of the first sheet: what each says of itself, such as `ref="A1:B3"`. */
export const listed = (tables: readonly string[]): { readonly behind: string; readonly more: readonly Part[] } => ({
  behind: tables.length === 0 ? '' : `<tableParts count="${tables.length}">${tables.map((_, at) => `<tablePart r:id="rId${at + 1}"/>`).join('')}</tableParts>`,
  more: tables.length === 0 ? [] : [
    { name: 'xl/worksheets/_rels/sheet1.xml.rels', content: relations(tables.map((_, at) => [`rId${at + 1}`, 'table', `../tables/table${at + 1}.xml`] as const)) },
    ...tables.map((says, at) => ({ name: `xl/tables/table${at + 1}.xml`, content: `<table xmlns="${OFFICE}/spreadsheetml/2006/main" id="${at + 1}" name="T${at + 1}" displayName="T${at + 1}" ${says}><tableColumns count="1"><tableColumn id="1" name="x"/></tableColumns></table>` })),
  ],
});

export function xlsx(sheets: readonly SheetMade[], options: { readonly formats?: readonly string[]; readonly styles?: string; readonly book?: string; readonly shared?: string; readonly more?: readonly Part[] } = {}): Uint8Array<ArrayBuffer> {
  const formats = options.formats ?? [];
  const styles = options.styles ?? `<numFmts>${formats.map((format, index) => `<numFmt numFmtId="${200 + index}" formatCode="${escaped(format)}"/>`).join('')}</numFmts><fonts><font/><font><b/></font></fonts><fills><fill/></fills><cellXfs><xf numFmtId="0" fontId="0" fillId="0"/>${formats.map((_, index) => `<xf numFmtId="${200 + index}" fontId="0" fillId="0"/>`).join('')}<xf numFmtId="0" fontId="1" fillId="0"/></cellXfs>`;
  return office('spreadsheetml.sheet', 'xl/workbook.xml', [
    { name: 'xl/workbook.xml', content: `<workbook ${SHEET}>${options.book ?? ''}<sheets>${sheets.map(({ name, state }, index) => `<sheet name="${escaped(name)}" sheetId="${index + 1}" r:id="rId${index + 1}"${state === undefined ? '' : ` state="${state}"`}/>`).join('')}</sheets></workbook>` },
    { name: 'xl/_rels/workbook.xml.rels', content: relations([...sheets.map((_, index) => [`rId${index + 1}`, 'worksheet', `worksheets/sheet${index + 1}.xml`] as const), ['rIdS', 'styles', 'styles.xml'], ['rIdT', 'sharedStrings', 'sharedStrings.xml']]) },
    { name: 'xl/styles.xml', content: `<styleSheet ${SHEET}>${styles}</styleSheet>` },
    { name: 'xl/sharedStrings.xml', content: `<sst ${SHEET}>${options.shared ?? ''}</sst>` },
    ...sheets.map(({ rows = [], xml, before = '', behind = '', rowSays = {} }, index): Part => ({
      name: `xl/worksheets/sheet${index + 1}.xml`,
      content: xml ?? `<worksheet ${SHEET}>${before}<sheetData>${rows.map((cells, row) => `<row r="${row + 1}" ${rowSays[row + 1] ?? ''}>${cells.map((value, column) => {
        const place = `${columnName(column)}${row + 1}`;
        if (value === undefined) return '';
        if (typeof value === 'number') return `<c r="${place}"><v>${value}</v></c>`;
        return value.startsWith('<c ') ? value.replace('@', place) : `<c r="${place}" t="inlineStr"><is><t>${escaped(value)}</t></is></c>`;
      }).join('')}</row>`).join('')}</sheetData>${behind}</worksheet>`,
    })),
  ], options.more ?? []);
}

/** ------- PowerPoint ------- */
export interface ShapeMade {
  readonly text: string | readonly string[];
  readonly title?: boolean;
  /** Within its first property, for `hidden="1"`. */
  readonly says?: string;
  readonly look?: string;
  readonly box?: readonly [x: number, y: number, width: number, height: number];
  readonly fill?: string;
  readonly bullets?: boolean;
}
const inches = (value: number): number => Math.round(value * 914_400);
export const place = ([x, y, width, height]: readonly [number, number, number, number]): string => `<a:xfrm><a:off x="${inches(x)}" y="${inches(y)}"/><a:ext cx="${inches(width)}" cy="${inches(height)}"/></a:xfrm>`;
export const shape = ({ text, title, says = '', look = '', box, fill, bullets }: ShapeMade): string =>
  `<p:sp><p:nvSpPr><p:cNvPr id="2" name="x" ${says}/><p:cNvSpPr/><p:nvPr>${title ? '<p:ph type="title"/>' : bullets ? '<p:ph type="body" idx="1"/>' : ''}</p:nvPr></p:nvSpPr><p:spPr>${box ? place(box) : ''}${fill === undefined ? '' : `<a:solidFill><a:srgbClr val="${fill}"/></a:solidFill>`}</p:spPr><p:txBody><a:bodyPr/>${[text].flat().map((one) => `<a:p><a:r><a:rPr ${look.startsWith('<') ? '' : look}>${look.startsWith('<') ? look : ''}</a:rPr><a:t>${escaped(one)}</a:t></a:r></a:p>`).join('')}</p:txBody></p:sp>`;
export const slideTable = (rows: readonly (readonly string[])[], look = 'firstRow="1"'): string =>
  `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="4" name="t"/></p:nvGraphicFramePr><p:xfrm><a:off x="0" y="0"/><a:ext cx="9" cy="9"/></p:xfrm><a:graphic><a:graphicData><a:tbl><a:tblPr ${look}/>${rows.map((cells) => `<a:tr h="1">${cells.map((one) => (one.startsWith('<a:tc') ? one : `<a:tc><a:txBody><a:p><a:r><a:t>${escaped(one)}</a:t></a:r></a:p></a:txBody></a:tc>`)).join('')}</a:tr>`).join('')}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`;

export function pptx(slides: readonly { readonly shapes: string; readonly says?: string; readonly notes?: string }[], more: readonly Part[] = []): Uint8Array<ArrayBuffer> {
  return office('presentationml.presentation', 'ppt/presentation.xml', [
    { name: 'ppt/presentation.xml', content: `<p:presentation ${NS}><p:sldIdLst>${slides.map((_, index) => `<p:sldId id="${256 + index}" r:id="rId${index + 1}"/>`).join('')}</p:sldIdLst><p:sldSz cx="${inches(10)}" cy="${inches(7.5)}"/></p:presentation>` },
    // The numbers of the files say nothing of the order.
    { name: 'ppt/_rels/presentation.xml.rels', content: relations(slides.map((_, index) => [`rId${index + 1}`, 'slide', `slides/slide${slides.length - index}.xml`] as const)) },
    ...slides.flatMap(({ shapes, says = '', notes }, index): Part[] => [
      { name: `ppt/slides/slide${slides.length - index}.xml`, content: `<p:sld ${NS} ${says}><p:cSld><p:spTree>${shapes}</p:spTree></p:cSld></p:sld>` },
      ...(notes === undefined ? [] : [
        { name: `ppt/slides/_rels/slide${slides.length - index}.xml.rels`, content: relations([['rId1', 'notesSlide', `../notesSlides/notesSlide${index + 1}.xml`]]) },
        { name: `ppt/notesSlides/notesSlide${index + 1}.xml`, content: `<p:notes ${NS}><p:cSld><p:spTree>${shape({ text: notes, bullets: true })}</p:spTree></p:cSld></p:notes>` },
      ]),
    ]),
  ], more);
}
