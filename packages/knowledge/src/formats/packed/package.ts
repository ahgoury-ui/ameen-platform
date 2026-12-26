/** An Office file: which kind it is by what it says of its main part, and how its parts lead to each other. */
import type { Collector } from '../../extract/blocks.js';
import { refused } from '../../reading/refused.js';
import { walk } from './xml.js';
import { Zip } from './zip.js';

export type Kind = 'word' | 'excel' | 'slides';
const MAIN: Readonly<Record<string, Kind>> = {
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml': 'word',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml': 'excel',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml': 'slides',
};

export interface Relation {
  /** The last word of its type: `styles`, `slide`, `hyperlink`. */
  readonly type: string;
  /** A part of this file. One that lies elsewhere is not kept: nothing outside the file is ever looked at. */
  readonly part: string;
}

const pathOf = (name: string): string => name.slice(0, name.lastIndexOf('/') + 1);

function resolve(from: string, target: string): string | undefined {
  const all = (target.startsWith('/') ? target.slice(1) : pathOf(from) + target).split('/');
  const parts: string[] = [];
  for (const part of all) {
    if (part === '..') {
      if (parts.pop() === undefined) return undefined;
    } else if (part !== '.' && part !== '') parts.push(part);
  }
  return parts.join('/');
}

export class OfficeFile {
  readonly #zip: Zip;
  readonly main: string;

  constructor(bytes: Uint8Array, kind: Kind) {
    this.#zip = new Zip(bytes);
    const types = this.#zip.text('[Content_Types].xml');
    if (types === undefined) throw refused('format_mismatch');
    const mains: [string, Kind][] = [];
    walk(types, {
      open(name, given) {
        const type = given.get('ContentType');
        const found = type !== undefined && Object.hasOwn(MAIN, type) ? MAIN[type] : undefined;
        if (name === 'ct:Override' && found) mains.push([(given.get('PartName') ?? '').replace(/^\//, ''), found]);
      },
      close: () => undefined,
    });
    const named = [...this.relations('').values()].filter(({ type }) => type === 'officeDocument');
    const [first] = mains;
    // One main part, and both places that name it name the same.
    if (mains.length !== 1 || !first || named.length !== 1 || named[0]?.part.toLowerCase() !== first[0].toLowerCase() || first[1] !== kind) throw refused('format_mismatch');
    this.main = first[0];
  }

  has(part: string): boolean {
    return this.#zip.has(part);
  }

  /** The text of a part the file cannot be read without. */
  need(part: string): string {
    const text = this.#zip.text(part);
    if (text === undefined) throw refused('malformed');
    return text;
  }

  text(part: string | undefined): string | undefined {
    return part === undefined ? undefined : this.#zip.text(part);
  }

  count(pattern: RegExp): number {
    return this.#zip.names().filter((name) => pattern.test(name)).length;
  }

  /** Where the parts a part speaks of are, by the name it gives them. `''`: the file itself. */
  relations(part: string): ReadonlyMap<string, Relation> {
    const found = new Map<string, Relation>();
    const text = this.#zip.text(`${pathOf(part)}_rels/${part.slice(part.lastIndexOf('/') + 1)}.rels`);
    if (text === undefined) return found;
    walk(text, {
      open(name, given) {
        const [id, type, target] = [given.get('Id'), given.get('Type'), given.get('Target')];
        if (name !== 'rel:Relationship' || id === undefined || type === undefined || target === undefined || given.get('TargetMode') === 'External') return;
        const at = resolve(part, target);
        if (at !== undefined) found.set(id, { type: type.slice(type.lastIndexOf('/') + 1), part: at });
      },
      close: () => undefined,
    });
    return found;
  }

  /** The part of a type another speaks of. */
  related(part: string, type: string): string | undefined {
    return [...this.relations(part).values()].find((one) => one.type === type)?.part;
  }

  /** What is told of a file whatever its kind: pictures whose text nobody read, and things put into it that a reader sees at most as a picture. */
  countLeft(into: Collector): void {
    into.pictures += this.count(/\/media\/[^/]+$|\/charts?(?:ex)?\/chart(?:ex)?\d*\.xml$|\/diagrams\/data\d*\.xml$/);
    into.hiddenParts += this.count(/\/embeddings\/[^/]+$|vbaproject\.bin$|\/activex\/activex\d*\.xml$/);
  }
}

/** Letters of Arabic in the form they have within a word, and Latin ones that are written as one sign: as the letters they are. */
export const unshaped = (text: string): string => text.replace(/[\ufb00-\ufdff\ufe70-\ufefc]/g, (sign) => sign.normalize('NFKC').trim());

/** `1`, `true` and `on` say yes, and so does a tag that says nothing. */
export const isOn = (value: string | undefined): boolean => value === undefined || !['0', 'false', 'off', 'none'].includes(value);
