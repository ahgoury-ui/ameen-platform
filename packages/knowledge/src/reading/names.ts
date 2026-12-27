/** Which reader a document goes to, by its name or by what an address says of it. What cannot be read is refused here with what to do about it. */
import { refusal } from '../common.js';
import type { TextFormat } from '../extract/index.js';
import type { PictureFormat } from '../pictures/picture.js';
import type { Format } from './kinds.js';
import { READ_REFUSALS } from './refused.js';

const BY_ENDING: Readonly<Record<string, Format>> = {
  txt: 'text', text: 'text', md: 'markdown', markdown: 'markdown', html: 'html', htm: 'html', xhtml: 'html', json: 'json', csv: 'csv', tsv: 'csv', pdf: 'pdf', docx: 'docx', xlsx: 'xlsx', pptx: 'pptx',
};
const PICTURES: Readonly<Record<string, PictureFormat>> = { png: 'png', jpg: 'jpeg', jpeg: 'jpeg' };
const OTHER_PICTURES = ['gif', 'tif', 'tiff', 'bmp', 'webp', 'heic', 'svg'];
const SAVE = (as: string): string => `this kind of file is not read. Open it and save it as ${as}`;
const INSTEAD: Readonly<Record<string, string>> = {
  ...Object.fromEntries(['doc', 'docm', 'dot', 'dotx', 'dotm', 'odt', 'rtf', 'pages', 'wpd'].map((ending) => [ending, SAVE('a Word document (.docx) or PDF')])),
  ...Object.fromEntries(['xls', 'xlsm', 'xlsb', 'xlt', 'xltx', 'xltm', 'ods', 'numbers'].map((ending) => [ending, SAVE('an Excel workbook (.xlsx) or CSV')])),
  ...Object.fromEntries(['ppt', 'pptm', 'pps', 'ppsx', 'pot', 'potx', 'odp', 'key'].map((ending) => [ending, SAVE('a PowerPoint presentation (.pptx) or PDF')])),
  ...Object.fromEntries(['eml', 'msg', 'mbox'].map((ending) => [ending, 'e-mails are not read, because they are about persons. Put what customers may be told into a document of its own'])),
  ...Object.fromEntries(['png', 'jpg', 'jpeg', ...OTHER_PICTURES].map((ending) => [ending, 'pictures are not read. Give what is written in it as text'])),
};
const BY_TYPE: Readonly<Record<string, TextFormat>> = { 'text/plain': 'text', 'text/markdown': 'markdown', 'text/html': 'html', 'application/xhtml+xml': 'html', 'application/json': 'json', 'text/csv': 'csv', 'text/tab-separated-values': 'csv' };

/** `pictures`: whether they are read here. */
export function formatOfName(name: string, pictures = false): Format {
  const ending = /\.([A-Za-z0-9]{1,10})$/.exec(name)?.[1]?.toLowerCase() ?? '';
  if (pictures && Object.hasOwn(PICTURES, ending)) return PICTURES[ending] as PictureFormat;
  if (pictures && OTHER_PICTURES.includes(ending)) throw refusal('format_unsupported', 'this kind of picture is not read. Save it as PNG or JPEG');
  const format = Object.hasOwn(BY_ENDING, ending) ? BY_ENDING[ending] : undefined;
  if (!format) throw refusal('format_unsupported', Object.hasOwn(INSTEAD, ending) ? (INSTEAD[ending] as string) : READ_REFUSALS.format_unsupported);
  return format;
}

/** An address gives pages and plain data. A file it leads to is given as a file. */
export function formatOfType(contentType: string): { readonly format: TextFormat; readonly charset?: string } {
  const format = BY_TYPE[(contentType.split(';')[0] as string).trim().toLowerCase()];
  if (!format) throw refusal('type_refused', 'the address does not answer with a page. Save what it gives and add it as a file');
  const charset = /;\s{0,8}charset\s{0,8}=\s{0,8}"?([A-Za-z0-9_-]{1,32})/i.exec(contentType)?.[1];
  return { format, ...(charset === undefined ? {} : { charset }) };
}
