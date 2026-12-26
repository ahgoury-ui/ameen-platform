/** From a document that is text to the text that can be searched. */
import { Pace, type GiveWay } from '../pace.js';
import { refused } from '../reading/refused.js';
import { Collector, type Extracted } from './blocks.js';
import { readCsv, readJson } from './data.js';
import { assertDecoded } from './decode.js';
import { readHtml } from './html.js';
import { readMarkdown, readPlain } from './markdown.js';

export const TEXT_FORMATS = Object.freeze(['text', 'markdown', 'html', 'json', 'csv'] as const);
export type TextFormat = (typeof TEXT_FORMATS)[number];

export interface TextLimits {
  readonly maxDocumentCharacters: number;
  readonly maxSourceCharacters: number;
}

const READERS = { text: readPlain, markdown: readMarkdown, html: readHtml, json: readJson, csv: readCsv } satisfies Record<TextFormat, (text: string, into: Collector) => Promise<void>>;

export async function extract(text: string, format: TextFormat, limits: TextLimits, giveWay?: GiveWay): Promise<Extracted> {
  if (text.length > limits.maxDocumentCharacters) throw refused('too_large', `the document is longer than ${limits.maxDocumentCharacters} characters`);
  const into = new Collector(limits.maxSourceCharacters, new Pace(giveWay));
  // A mark that says how the bytes were ordered is no part of the text.
  await READERS[format](assertDecoded(text.startsWith('\ufeff') ? text.slice(1) : text), into);
  return into.done();
}
