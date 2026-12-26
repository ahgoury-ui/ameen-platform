/** From a document as it is given to the text that can be searched. */
import { Pace, refusal, type GiveWay, type KnowledgeLimits } from '../common.js';
import { Collector, type Extracted } from './blocks.js';
import { readCsv, readJson } from './data.js';
import { assertDecoded } from './decode.js';
import { readHtml } from './html.js';
import { readMarkdown, readPlain } from './markdown.js';

export const FORMATS = Object.freeze(['text', 'markdown', 'html', 'json', 'csv'] as const);
export type Format = (typeof FORMATS)[number];

const BY_ENDING: Readonly<Record<string, Format>> = { txt: 'text', text: 'text', md: 'markdown', markdown: 'markdown', html: 'html', htm: 'html', xhtml: 'html', json: 'json', csv: 'csv', tsv: 'csv' };
const BY_TYPE: Readonly<Record<string, Format>> = { 'text/plain': 'text', 'text/markdown': 'markdown', 'text/html': 'html', 'application/xhtml+xml': 'html', 'application/json': 'json', 'text/csv': 'csv', 'text/tab-separated-values': 'csv' };
const UNSUPPORTED = 'only text, Markdown, HTML, JSON and CSV can be read; a PDF or Word file has to be saved as one of these first';

export function formatOfName(name: string): Format {
  const format = BY_ENDING[/\.([A-Za-z0-9]{1,10})$/.exec(name)?.[1]?.toLowerCase() ?? ''];
  if (!format) throw refusal('format_unsupported', UNSUPPORTED);
  return format;
}

export function formatOfType(contentType: string): { readonly format: Format; readonly charset?: string } {
  const format = BY_TYPE[(contentType.split(';')[0] as string).trim().toLowerCase()];
  if (!format) throw refusal('type_refused', `the address does not answer with a document that can be read: ${UNSUPPORTED}`);
  const charset = /;\s{0,8}charset\s{0,8}=\s{0,8}"?([A-Za-z0-9_-]{1,32})/i.exec(contentType)?.[1];
  return { format, ...(charset === undefined ? {} : { charset }) };
}

const READERS = { text: readPlain, markdown: readMarkdown, html: readHtml, json: readJson, csv: readCsv } satisfies Record<Format, (text: string, into: Collector) => Promise<void>>;

export async function extract(text: string, format: Format, limits: KnowledgeLimits, giveWay?: GiveWay): Promise<Extracted> {
  if (text.length > limits.maxDocumentCharacters) throw refusal('too_large', `the document is longer than ${limits.maxDocumentCharacters} characters`);
  const into = new Collector(limits.maxSourceCharacters, new Pace(giveWay));
  // A mark that says how the bytes were ordered is no part of the text.
  await READERS[format](assertDecoded(text.startsWith('\ufeff') ? text.slice(1) : text), into);
  return into.done();
}
