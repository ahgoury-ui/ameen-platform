/**
 * Goes over the XML of an Office file once, from its beginning to its end. It knows no entities but
 * the five that XML has by itself, and a file that declares its own is refused: they are how a short
 * file becomes an endless one, or names files of the machine that reads it.
 */
import { refused } from '../../reading/refused.js';

const MAX_DEPTH = 200;
const MOST_SPACES = 200;
const NAMED: Readonly<Record<string, string>> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

/** The namespaces whose elements are read, by a short name. Each has an address of the standard's strict form as well. An element of any other is none of these, whatever it calls itself. */
const SPACES: ReadonlyMap<string, string> = new Map([
  ['http://schemas.openxmlformats.org/wordprocessingml/2006/main', 'w'], ['http://purl.oclc.org/ooxml/wordprocessingml/main', 'w'],
  ['http://schemas.openxmlformats.org/spreadsheetml/2006/main', 'x'], ['http://purl.oclc.org/ooxml/spreadsheetml/main', 'x'],
  ['http://schemas.openxmlformats.org/presentationml/2006/main', 'p'], ['http://purl.oclc.org/ooxml/presentationml/main', 'p'],
  ['http://schemas.openxmlformats.org/drawingml/2006/main', 'a'], ['http://purl.oclc.org/ooxml/drawingml/main', 'a'],
  ['http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'r'], ['http://purl.oclc.org/ooxml/officeDocument/relationships', 'r'],
  ['http://schemas.openxmlformats.org/officeDocument/2006/math', 'm'], ['http://purl.oclc.org/ooxml/officeDocument/math', 'm'],
  ['http://schemas.openxmlformats.org/package/2006/relationships', 'rel'], ['http://schemas.openxmlformats.org/package/2006/content-types', 'ct'],
  ['http://schemas.openxmlformats.org/markup-compatibility/2006', 'mc'], ['http://schemas.microsoft.com/office/word/2010/wordprocessingShape', 'wps'], ['urn:schemas-microsoft-com:vml', 'v'],
]);

/** What stands in a tag: `w:val` for one of a namespace, `val` for one without. */
export type Attributes = ReadonlyMap<string, string>;

export interface Handler {
  /** `name` with its namespace, as `w:p`; `?:p` for one that is not known. */
  open(name: string, attributes: Attributes, prefixes: (prefix: string) => string | undefined): void;
  close(name: string): void;
  text?(text: string): void;
}

const broken = (): Error => refused('malformed');

function decode(text: string): string {
  if (!text.includes('&')) return text;
  return text.replace(/&(?:#(\d{1,7})|#x([0-9a-fA-F]{1,6})|([A-Za-z]{1,8}));|&/g, (_whole, decimal?: string, hex?: string, name?: string) => {
    if (name !== undefined && Object.hasOwn(NAMED, name)) return NAMED[name] as string;
    const code = decimal !== undefined ? Number(decimal) : hex !== undefined ? Number.parseInt(hex, 16) : -1;
    if (code <= 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) throw broken();
    return String.fromCodePoint(code);
  });
}

type Scope = ReadonlyMap<string, string>;
const isSpace = (sign: string | undefined): boolean => sign === ' ' || sign === '\n' || sign === '\r' || sign === '\t';

class Walk {
  readonly #open: { readonly raw: string; readonly name: string; readonly scope: Scope }[] = [];
  #scope: Scope = new Map();
  #spaces = 0;

  constructor(private readonly xml: string, private readonly handler: Handler) {}

  run(): void {
    const { xml, handler } = this;
    let at = xml.startsWith('\ufeff') ? 1 : 0;
    let seen = false;
    while (at < xml.length) {
      const next = xml.indexOf('<', at);
      const text = xml.slice(at, next < 0 ? xml.length : next);
      if (this.#open.length > 0) handler.text?.(decode(text));
      else if (text.trim() !== '') throw broken();
      if (next < 0) break;
      if (xml[next + 1] === '?') at = this.#behind('?>', next);
      else if (xml.startsWith('<!--', next)) at = this.#behind('-->', next + 4);
      else if (xml.startsWith('<![CDATA[', next)) {
        at = this.#behind(']]>', next);
        handler.text?.(xml.slice(next + 9, at - 3));
      } else if (xml[next + 1] === '!') throw broken();
      else if (xml[next + 1] === '/') at = this.#end(next);
      else {
        if (seen && this.#open.length === 0) throw broken();
        seen = true;
        at = this.#begin(next);
      }
    }
    if (this.#open.length > 0 || !seen) throw broken();
  }

  #behind(sign: string, from: number): number {
    const at = this.xml.indexOf(sign, from);
    if (at < 0) throw broken();
    return at + sign.length;
  }

  #end(at: number): number {
    const end = this.xml.indexOf('>', at);
    const last = this.#open.pop();
    if (end < 0 || !last || this.xml.slice(at + 2, end).trimEnd() !== last.raw) throw broken();
    this.handler.close(last.name);
    this.#scope = last.scope;
    return end + 1;
  }

  #begin(at: number): number {
    const { xml } = this;
    let end = at + 1;
    while (end < xml.length && !isSpace(xml[end]) && xml[end] !== '>' && xml[end] !== '/') end += 1;
    const raw = xml.slice(at + 1, end);
    if (raw === '' || raw.length > 200) throw broken();
    const given: [string, string][] = [];
    const [next, empty] = this.#attributes(end, given);
    const before = this.#scope;
    this.#declare(given);
    const name = this.#nameOf(raw, true);
    if (this.#open.length >= MAX_DEPTH) throw refused('too_deep');
    const attributes = new Map(given.filter(([key]) => key !== 'xmlns' && !key.startsWith('xmlns:')).map(([key, value]) => [this.#nameOf(key, false), value]));
    const scope = this.#scope;
    this.handler.open(name, attributes, (prefix) => scope.get(prefix));
    if (empty) {
      this.handler.close(name);
      this.#scope = before;
    } else this.#open.push({ raw, name, scope: before });
    return next;
  }

  #attributes(from: number, into: [string, string][]): readonly [next: number, empty: boolean] {
    const { xml } = this;
    const names = new Set<string>();
    let at = from;
    for (;;) {
      while (isSpace(xml[at])) at += 1;
      if (xml[at] === '>') return [at + 1, false];
      if (xml[at] === '/' && xml[at + 1] === '>') return [at + 2, true];
      const equals = xml.indexOf('=', at);
      if (equals < 0 || equals - at > 200) throw broken();
      const name = xml.slice(at, equals).trim();
      at = equals + 1;
      while (isSpace(xml[at])) at += 1;
      const quote = xml[at];
      if ((quote !== '"' && quote !== "'") || name === '' || /[\s<>"'/]/.test(name) || names.has(name)) throw broken();
      const end = xml.indexOf(quote, at + 1);
      if (end < 0) throw broken();
      const value = xml.slice(at + 1, end);
      if (value.includes('<')) throw broken();
      names.add(name);
      into.push([name, decode(value)]);
      at = end + 1;
    }
  }

  #declare(given: readonly (readonly [string, string])[]): void {
    const declared = given.filter(([key]) => key === 'xmlns' || key.startsWith('xmlns:'));
    if (declared.length === 0) return;
    this.#spaces += declared.length;
    // Each one costs the size of all before it.
    if (this.#spaces > 100_000 || this.#scope.size + declared.length > MOST_SPACES) throw broken();
    this.#scope = new Map([...this.#scope, ...declared.map(([key, uri]): [string, string] => [key.slice(6), uri])]);
  }

  #nameOf(raw: string, element: boolean): string {
    const colon = raw.indexOf(':');
    if (colon < 0 && !element) return raw;
    const uri = this.#scope.get(colon < 0 ? '' : raw.slice(0, colon));
    return `${(uri === undefined ? undefined : SPACES.get(uri)) ?? '?'}:${raw.slice(colon + 1)}`;
  }
}

export function walk(xml: string, handler: Handler): void {
  new Walk(xml, handler).run();
}
