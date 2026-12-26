/** Makes small PDF files with invented content, for tests: page contents are written as they stand in a file, and letters of any script through a font that names its characters. */
const latin1 = (text: string): Uint8Array<ArrayBuffer> => new Uint8Array(Buffer.from(text, 'latin1'));

export interface PdfOptions {
  /** More objects, from number 10 on, as they are written between `obj` and `endobj`. */
  readonly objects?: readonly string[];
  /** Put into the dictionary of each page, of its resources, of the catalog, and of the trailer. */
  readonly page?: string;
  readonly resources?: string;
  readonly fonts?: string;
  readonly catalog?: string;
  readonly trailer?: string;
}

/** Every character that a test may write through the font `/U`: its number there is its place in the list. */
const UNICODE = [...new Set([...'﻿ ابتثجحخدذرزسشصضطظعغفقكلمنهويىةءآأإؤئ٠١٢٣٤٥٦٧٨٩،؟.()0123456789:-abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ%/', ...Array.from({ length: 0x8d }, (_, n) => String.fromCodePoint(0xfe70 + n)), '\u064b', '\u064e', '\u0651', '\ue001', '\u200b', ','])];
const hex = (code: number): string => code.toString(16).padStart(4, '0');
/** `mapped`: what the font says a character is, where a test lets it say something else than what is drawn. */
const toUnicode = (mapped: ReadonlyMap<string, string>): string => {
  const lines = UNICODE.map((sign, index) => `<${hex(index)}> <${[...(mapped.get(sign) ?? sign)].map((one) => hex(one.codePointAt(0) as number)).join('')}>`);
  const blocks: string[] = [];
  for (let from = 0; from < lines.length; from += 100) blocks.push(`${lines.slice(from, from + 100).length} beginbfchar\n${lines.slice(from, from + 100).join('\n')}\nendbfchar`);
  return `/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CMapName /T def /CMapType 2 def 1 begincodespacerange <0000> <ffff> endcodespacerange\n${blocks.join('\n')}\nendcmap end end`;
};
const stream = (content: string, more = ''): string => `<< /Length ${content.length}${more} >>\nstream\n${content}\nendstream`;

export function pdf(pages: readonly string[], options: PdfOptions = {}, mapped: ReadonlyMap<string, string> = new Map()): Uint8Array<ArrayBuffer> {
  const objects = new Map<number, string>();
  const first = 10 + (options.objects?.length ?? 0);
  const kids = pages.map((_, index) => `${first + 2 * index} 0 R`).join(' ');
  objects.set(1, `<< /Type /Catalog /Pages 2 0 R ${options.catalog ?? ''} >>`);
  objects.set(2, `<< /Type /Pages /Count ${pages.length} /Kids [${kids}] >>`);
  objects.set(3, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  objects.set(4, '<< /Type /Font /Subtype /Type0 /BaseFont /Invented /Encoding /Identity-H /DescendantFonts [5 0 R] /ToUnicode 6 0 R >>');
  objects.set(5, '<< /Type /Font /Subtype /CIDFontType2 /BaseFont /Invented /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /DW 500 /FontDescriptor 7 0 R >>');
  // The same, bold.
  objects.set(8, '<< /Type /Font /Subtype /Type0 /BaseFont /Invented-Bold /Encoding /Identity-H /DescendantFonts [9 0 R] /ToUnicode 6 0 R >>');
  objects.set(9, '<< /Type /Font /Subtype /CIDFontType2 /BaseFont /Invented-Bold /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /DW 500 /FontDescriptor << /Type /FontDescriptor /FontName /Invented-Bold /Flags 4 /FontBBox [0 -200 1000 900] /ItalicAngle 0 /Ascent 900 /Descent -200 /CapHeight 700 /StemV 80 >> >>');
  objects.set(6, stream(toUnicode(mapped)));
  objects.set(7, '<< /Type /FontDescriptor /FontName /Invented /Flags 4 /FontBBox [0 -200 1000 900] /ItalicAngle 0 /Ascent 900 /Descent -200 /CapHeight 700 /StemV 80 >>');
  options.objects?.forEach((body, index) => objects.set(10 + index, body));
  pages.forEach((content, index) => {
    const at = first + 2 * index;
    objects.set(at, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Contents ${at + 1} 0 R /Resources << /Font << /F 3 0 R /U 4 0 R /V 8 0 R /B << /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >> ${options.fonts ?? ''} >> ${options.resources ?? ''} >> ${options.page ?? ''} >>`);
    objects.set(at + 1, stream(content));
  });
  let [file, table] = ['%PDF-1.7\n', ''];
  const last = Math.max(...objects.keys());
  for (let number = 1; number <= last; number += 1) {
    const body = objects.get(number);
    table += body === undefined ? '0000000000 65535 f \n' : `${String(file.length).padStart(10, '0')} 00000 n \n`;
    if (body !== undefined) file += `${number} 0 obj\n${body}\nendobj\n`;
  }
  return latin1(`${file}xref\n0 ${last + 1}\n0000000000 65535 f \n${table}trailer\n<< /Size ${last + 1} /Root 1 0 R ${options.trailer ?? ''} >>\nstartxref\n${file.length}\n%%EOF\n`);
}

/** A line of Latin letters. */
export const line = (x: number, y: number, text: string, size = 11, bold = false): string => `BT /${bold ? 'B' : 'F'} ${size} Tf ${x} ${y} Td (${text.replace(/[\\()]/g, '\\$&')}) Tj ET\n`;

/** A line of any letters as it is seen, from left to right. Each letter is half as wide as the line is high. */
export const seen = (x: number, y: number, text: string, size = 11, bold = false): string => `BT /${bold ? 'V' : 'U'} ${size} Tf ${x} ${y} Td <${[...text].map((sign) => {
  const at = UNICODE.indexOf(sign);
  if (at < 0) throw new Error(`the font has no ${sign}`);
  return hex(at);
}).join('')}> Tj ET\n`;

/** Forms of a letter within a word, as a page draws them: alone, at the end, at the beginning, in the middle. Those that take no letter after them have two. */
const FORMS: Readonly<Record<string, readonly number[]>> = {
  ا: [0xfe8d, 0xfe8e], ب: [0xfe8f, 0xfe90, 0xfe91, 0xfe92], ت: [0xfe95, 0xfe96, 0xfe97, 0xfe98], ة: [0xfe93, 0xfe94], ج: [0xfe9d, 0xfe9e, 0xfe9f, 0xfea0], ح: [0xfea1, 0xfea2, 0xfea3, 0xfea4], د: [0xfea9, 0xfeaa], ر: [0xfead, 0xfeae], س: [0xfeb1, 0xfeb2, 0xfeb3, 0xfeb4], ش: [0xfeb5, 0xfeb6, 0xfeb7, 0xfeb8], ع: [0xfec9, 0xfeca, 0xfecb, 0xfecc], ف: [0xfed1, 0xfed2, 0xfed3, 0xfed4], ق: [0xfed5, 0xfed6, 0xfed7, 0xfed8], ك: [0xfed9, 0xfeda, 0xfedb, 0xfedc], ل: [0xfedd, 0xfede, 0xfedf, 0xfee0], م: [0xfee1, 0xfee2, 0xfee3, 0xfee4], ن: [0xfee5, 0xfee6, 0xfee7, 0xfee8], ه: [0xfee9, 0xfeea, 0xfeeb, 0xfeec], و: [0xfeed, 0xfeee], ي: [0xfef1, 0xfef2, 0xfef3, 0xfef4],
};

/** Arabic as most programs put it on a page: each letter in the form it has in its word, and the line from left to right, so that its last letter comes first. Numbers and Latin words keep their order. */
export function drawn(text: string, forms = true): string {
  const signs = [...text];
  const joins = (at: number): boolean => (FORMS[signs[at] ?? '']?.length ?? 0) === 4;
  const shaped = signs.map((sign, at) => {
    const own = FORMS[sign];
    if (!own || !forms) return sign;
    const [before, after] = [joins(at - 1), FORMS[signs[at + 1] ?? ''] !== undefined && own.length === 4];
    return String.fromCodePoint(own[before ? (after ? 3 : 1) : after ? 2 : 0] as number);
  }).join('');
  return [...shaped].reverse().join('').replace(/[0-9A-Za-z][0-9A-Za-z .,:%/-]*[A-Za-z]|%?[0-9٠-٩A-Za-z][0-9٠-٩A-Za-z.,:%/-]*[0-9٠-٩A-Za-z%]|[0-9٠-٩]/g, (part) => [...part].reverse().join('')).replace(/[()]/g, (sign) => (sign === '(' ? ')' : '('));
}
/** The same line where a page has it, ending at the right. */
export const arabic = (right: number, y: number, text: string, size = 11, forms = true, bold = false): string => ((shown) => seen(right - ([...shown].length * size) / 2, y, shown, size, bold))(drawn(text, forms));
