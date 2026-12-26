/**
 * Reads tags as a browser does: where one ends, what stands in it, which elements are open, and
 * whether one of them hides what is in it. Where a page leaves room for doubt, text counts as
 * hidden. Every part of a page is gone over once, whatever is in it.
 */
import { refused } from '../reading/refused.js';
import { decodeEntities } from './entities.js';
import { isUnseenColour, styleHides } from './styles.js';

const MAX_DEPTH = 512;
/** Elements whose content is no text of the page. Their end is looked for as it is written. */
export const RAW: ReadonlySet<string> = new Set(['script', 'style', 'template', 'noscript', 'iframe', 'object', 'svg', 'math', 'textarea', 'select', 'xmp', 'noembed', 'noframes', 'audio', 'video', 'canvas']);
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
/** Elements that are blocks of their own. The end of another element does not reach out of one. */
export const BREAKS: ReadonlySet<string> = new Set(['p', 'div', 'section', 'article', 'main', 'header', 'aside', 'ul', 'ol', 'li', 'dl', 'dt', 'dd', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'caption', 'blockquote', 'pre', 'figure', 'figcaption', 'hr', 'form', 'fieldset', 'legend', 'address', 'details', 'summary', 'body', 'html', 'head', 'title', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6']);
const SPECIAL = new Set([...BREAKS, 'td', 'th', 'nav', 'footer', 'button', 'dialog', 'menu', 'center', 'marquee', 'hgroup', 'search']);
/** An element that a new one of the same name ends, where the page left out the end. */
const ENDS_ITSELF = new Set(['p', 'li', 'dt', 'dd', 'tr', 'td', 'th', 'option']);
/** Blocks inside a paragraph: a browser ends the paragraph there. */
const NOT_IN_P = new Set([...BREAKS].filter((name) => !['tr', 'thead', 'tbody', 'tfoot', 'caption', 'legend', 'body', 'html', 'head', 'title'].includes(name)));
/** What is struck through does not hold any more. */
export const STRUCK: ReadonlySet<string> = new Set(['del', 's', 'strike']);
/** Elements a browser opens again after the block they were left open in. */
const COMES_BACK = new Set(['a', 'b', 'big', 'code', 'em', 'font', 'i', 'nobr', 's', 'small', 'strike', 'strong', 'tt', 'u']);
const CELLS = new Set(['td', 'th', 'tr', 'thead', 'tbody', 'tfoot', 'caption']);
/** Names that pages give to text that only a screen reader gets, or nobody. */
const HIDING_CLASS = /(?:^|\s)(?:hidden|hide|d-none|invisible|collapse|sr-only|visually-?hidden|screen-reader(?:-text|-only)?|offscreen|off-screen)(?:\s|$)/i;

export interface Tag {
  readonly name: string;
  readonly closing: boolean;
  readonly hidden: boolean;
  /** Its name in the page, and its classes, in small letters. */
  readonly id: string;
  readonly classes: ReadonlySet<string>;
  /** It may hide text in a way that is not read here: it fetches a style sheet, or says more of itself than is looked at. */
  readonly unread: boolean;
  /** What it says of its colours, as a style. */
  readonly colours: string;
  /** Over how many columns and rows a cell goes. */
  readonly across: number;
  readonly down: number;
  /** Where the text after it begins. -1: it never ends, and nobody can say what it holds. */
  readonly end: number;
}

const LOOKED_AT = new Set(['hidden', 'aria-hidden', 'popover', 'style', 'class', 'color', 'id', 'rel', 'bgcolor', 'background', 'text', 'colspan', 'rowspan']);
/** Of one attribute no more than this is looked at. */
const MOST_OF_ONE = 10_000;
/** A colour as it is written outside a style. */
const oldColour = (value: string): string => ((colour) => (/^[0-9a-f]{6}$/.test(colour) ? `#${colour}` : colour))(value.trim().toLowerCase());
const isSpace = (sign: string | undefined): boolean => sign === ' ' || sign === '\n' || sign === '\t' || sign === '\f' || sign === '\r';

/** What stands in a tag behind its name, sign by sign as the standard reads it, however long it is. */
function readAttributes(html: string, from: number): { readonly end: number; readonly found: ReadonlyMap<string, string> } {
  const found = new Map<string, string>();
  const skipSpace = (at: number): number => {
    let next = at;
    while (isSpace(html[next])) next += 1;
    return next;
  };
  let at = from;
  while (at < html.length) {
    while (isSpace(html[at]) || html[at] === '/') at += 1;
    if (html[at] === '>') return { end: at + 1, found };
    const began = at;
    // A name takes everything but these, an equals sign in the first place included.
    do at += 1;
    while (at < html.length && html[at] !== '>' && html[at] !== '/' && html[at] !== '=' && !isSpace(html[at]));
    const name = at - began > 40 ? '' : html.slice(began, at).toLowerCase();
    const next = skipSpace(at);
    let value = '';
    if (html[next] === '=') {
      const first = skipSpace(next + 1);
      const quote = html[first];
      if (quote === '"' || quote === "'") {
        const close = html.indexOf(quote, first + 1);
        if (close < 0) break;
        [value, at] = [html.slice(first + 1, close), close + 1];
      } else {
        at = first;
        while (at < html.length && html[at] !== '>' && !isSpace(html[at])) at += 1;
        value = html.slice(first, at);
      }
    }
    if (LOOKED_AT.has(name) && !found.has(name)) found.set(name, value);
  }
  return { end: -1, found };
}

function isHidden(found: ReadonlyMap<string, string>, read: (name: string) => string | undefined): boolean {
  if (found.has('hidden') || found.has('popover') || !['false', '', 'undefined'].includes(read('aria-hidden')?.trim().toLowerCase() ?? '')) return true;
  const colour = read('color');
  // Letters of a class that stand there as an entity nobody reads can spell any class.
  return HIDING_CLASS.test(read('class') ?? '') || /&[a-z]\w*;/i.test(read('class') ?? '') || styleHides(read('style') ?? '') || (colour !== undefined && isUnseenColour(oldColour(colour)));
}

/** A tag that says nothing of itself. */
const PLAIN = { hidden: false, id: '', classes: new Set<string>(), unread: false, colours: '', across: 1, down: 1 };

/** A number as a browser reads it: what does not begin with one is 1, and 0 is all there are. */
const spanIn = (value: string, most: number): number => {
  const [, digits] = /^\s*\+?(\d+)/.exec(value.slice(0, 30)) ?? [];
  return digits === undefined ? 1 : Number(digits) === 0 ? most : Math.min(most, Number(digits));
};
const [MOST_ACROSS, MOST_DOWN] = [1000, 65_534];

/** The tag that begins at `at`. `undefined`: the sign there begins none. */
export function readTag(html: string, at: number): Tag | undefined {
  const closing = html[at + 1] === '/';
  const from = at + (closing ? 2 : 1);
  if (!/[A-Za-z]/.test(html[from] ?? '')) return undefined;
  let until = from;
  while (until < html.length && html[until] !== '/' && html[until] !== '>' && !isSpace(html[until])) until += 1;
  const { end, found } = readAttributes(html, until);
  const name = html.slice(from, Math.min(until, from + 100)).toLowerCase();
  if (closing || found.size === 0) return { ...PLAIN, name, closing, end };
  const decoded = new Map([...found].map(([attribute, value]) => [attribute, decodeEntities(value.slice(0, MOST_OF_ONE))]));
  const read = (attribute: string): string => (decoded.get(attribute) ?? '').toLowerCase();
  const colours = [['style', ''], ['bgcolor', 'background:'], ['background', 'background:url()'], ['color', 'color:'], ['text', 'color:']].flatMap(([attribute = '', name = '']) => (found.has(attribute) ? [`${name}${name === '' ? read(attribute) : oldColour(read(attribute))}`] : [])).join(';');
  const unread = ((name === 'link' && /(?:^|\s)stylesheet(?:\s|$)/.test(read('rel'))) || [...found.values()].some((value) => value.length > MOST_OF_ONE));
  return { name, closing, hidden: isHidden(found, (attribute) => decoded.get(attribute)), id: read('id').trim(), classes: new Set(read('class').split(/\s+/).filter((one) => one !== '')), unread, colours, across: read('colspan').trim() === '0' ? 1 : spanIn(read('colspan'), MOST_ACROSS), down: spanIn(read('rowspan'), MOST_DOWN), end };
}

/** Where a comment, a declaration or a processing instruction ends. */
export function skipDeclaration(html: string, at: number): number {
  if (html.startsWith('<!--', at)) {
    const short = /^<!--(?:-?>)/.exec(html.slice(at, at + 6));
    if (short) return at + short[0].length;
    const end = /--!?>/g;
    end.lastIndex = at + 4;
    const found = end.exec(html);
    return found ? found.index + found[0].length : html.length;
  }
  const end = html.indexOf('>', at);
  return end < 0 ? html.length : end + 1;
}

/** The end of a script. Inside `<!--`, a script within the script has an end of its own. */
function endOfScript(html: string, from: number): number {
  const signs = /<!--(?!-?>)|-->|<\/?script(?=[\s/>])/gi;
  signs.lastIndex = from;
  let [commented, inner] = [false, false];
  for (let found = signs.exec(html); found; found = signs.exec(html)) {
    const sign = found[0].toLowerCase();
    if (sign === '<!--') commented = true;
    else if (sign === '-->') [commented, inner] = [false, false];
    else if (sign === '<script') inner ||= commented;
    else if (inner) inner = false;
    else return found.index;
  }
  return -1;
}

/** Behind the end of an element whose content is not read; the end of the page where it is never closed. */
export function skipRaw(html: string, name: string, from: number, ends: Map<string, number>): number {
  // Once an end was looked for in vain it is not looked for again: a page full of openings stays one pass.
  if (ends.get(name) === -1) return html.length;
  let found: number;
  if (name === 'script') found = endOfScript(html, from);
  else {
    const pattern = new RegExp(`</${name}(?=[\\s/>])`, 'gi');
    pattern.lastIndex = from;
    found = pattern.exec(html)?.index ?? -1;
  }
  if (found < 0) {
    ends.set(name, -1);
    return html.length;
  }
  const end = html.indexOf('>', found);
  return end < 0 ? html.length : end + 1;
}

/** Which elements are open, and how many of them hide what is in them. */
export class Open {
  readonly #stack: { readonly name: string; readonly hides: boolean }[] = [];
  readonly #counts = new Map<string, number>();
  hiding = 0;

  open(name: string, hides: boolean): void {
    if (VOID.has(name)) return;
    if (ENDS_ITSELF.has(name) && this.#stack.at(-1)?.name === name) this.#pop();
    else if (NOT_IN_P.has(name)) this.close('p');
    if (this.#stack.length >= MAX_DEPTH) throw refused('too_deep', `the page nests deeper than ${MAX_DEPTH} elements`);
    this.#stack.push({ name, hides });
    this.#counts.set(name, (this.#counts.get(name) ?? 0) + 1);
    if (hides) this.hiding += 1;
  }

  /** An end closes its element only where a browser would let it reach that far. */
  close(name: string): void {
    if ((this.#counts.get(name) ?? 0) === 0) return;
    let across = false;
    for (let at = this.#stack.length - 1; at >= 0; at -= 1) {
      const { name: open, hides } = this.#stack[at] as { readonly name: string; readonly hides: boolean };
      if (open === name) {
        // Its end stands in a block that began within it: it ends, and the block goes on without it.
        if (!across) break;
        this.#drop(at);
        return;
      }
      if (hides && COMES_BACK.has(open)) return;
      if (CELLS.has(name) ? open === 'table' : name !== 'table' && (open === 'table' || CELLS.has(open))) return;
      if (SPECIAL.has(name) ? name === 'p' && open === 'button' : SPECIAL.has(open) && !COMES_BACK.has(name)) return;
      across ||= !SPECIAL.has(name) && SPECIAL.has(open);
    }
    while (this.#pop() !== name);
  }

  #pop(): string {
    return this.#drop(this.#stack.length - 1);
  }

  #drop(at: number): string {
    const [last] = this.#stack.splice(at, 1) as [{ readonly name: string; readonly hides: boolean }];
    this.#counts.set(last.name, (this.#counts.get(last.name) as number) - 1);
    if (last.hides) this.hiding -= 1;
    return last.name;
  }
}
