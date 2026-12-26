/**
 * Reads the visible text of a page. The reader is written by hand: it goes over the page once,
 * runs nothing, fetches nothing and follows nothing. What a visitor would not see is left out:
 * comments, scripts, styles, and whatever the page itself marks as hidden or moves off the screen.
 * A page can also hide text by rules in a style sheet, which are not read here; that is one reason
 * why a person looks at the text before it is used.
 */
import { refusal } from '../common.js';
import type { Collector } from './blocks.js';
import { decodeEntities } from './entities.js';

const MAX_DEPTH = 512;
/** Elements whose content is no text of the page. Their end is looked for as it is written. */
const RAW = new Set(['script', 'style', 'template', 'noscript', 'iframe', 'object', 'svg', 'math', 'textarea', 'select', 'xmp', 'noembed', 'noframes', 'audio', 'video', 'canvas']);
/** What stands around a page's content. */
const AROUND = new Set(['nav', 'footer', 'button', 'dialog', 'datalist']);
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
const BREAKS = new Set(['p', 'div', 'section', 'article', 'main', 'header', 'aside', 'ul', 'ol', 'li', 'dl', 'dt', 'dd', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'caption', 'blockquote', 'pre', 'figure', 'figcaption', 'hr', 'form', 'fieldset', 'legend', 'address', 'details', 'summary', 'body', 'html', 'head', 'title', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6']);
/** An element that a new one of the same name ends, where the page left out the end. */
const ENDS_ITSELF = new Set(['p', 'li', 'dt', 'dd', 'tr', 'td', 'th', 'option']);
const HIDDEN_STYLE = /(?:^|;)(?:display:none|visibility:(?:hidden|collapse)|opacity:0(?:\.0+)?(?=;|!|$)|font-size:0(?:\.0+)?(?:px|em|rem|pt|%)?(?=;|!|$)|(?:left|top|right|bottom|text-indent|margin-left|margin-top|margin-right):-\d{3,}|clip:rect\(0|clip-path:inset\((?:50|100)%|(?:max-)?(?:width|height):0(?:px)?(?=;|!|$)|transform:(?:scale\(0|translate[xy]?\(-\d{3,}))/;

interface Tag {
  readonly name: string;
  readonly closing: boolean;
  readonly hidden: boolean;
  /** Where the text after it begins. */
  readonly end: number;
}

const nameEnd = /[\s/>]/g;

/** The end of a tag: the first `>` that does not stand in a quoted value. -1 where there is none. */
function endOfTag(html: string, from: number): number {
  for (let at = from; at < html.length; at += 1) {
    const sign = html[at];
    if (sign === '>') return at;
    // A quote opens a value only behind an equals sign, as a browser reads it.
    if ((sign === '"' || sign === "'") && /=\s{0,8}$/.test(html.slice(Math.max(0, at - 9), at))) {
      const close = html.indexOf(sign, at + 1);
      if (close < 0) return -1;
      at = close;
    }
  }
  return -1;
}

function isHidden(attributes: string): boolean {
  if (attributes === '') return false;
  const found = new Map<string, string>();
  for (const [, name = '', double, single, bare] of attributes.slice(0, 20_000).matchAll(/([^\s"'>/=]{1,64})(?:\s{0,8}=\s{0,8}(?:"([^"]*)"|'([^']*)'|([^\s"'>]{1,2048})))?/g)) {
    const key = name.toLowerCase();
    if (!found.has(key)) found.set(key, double ?? single ?? bare ?? '');
  }
  if (found.has('hidden') || found.get('aria-hidden')?.trim().toLowerCase() === 'true') return true;
  const style = found.get('style');
  return style !== undefined && HIDDEN_STYLE.test(decodeEntities(style).replace(/\/\*.{0,200}?\*\//gs, '').replace(/\s+/g, '').toLowerCase());
}

function readTag(html: string, at: number): Tag | undefined {
  const closing = html[at + 1] === '/';
  const from = at + (closing ? 2 : 1);
  if (!/[A-Za-z]/.test(html[from] ?? '')) return undefined;
  const close = endOfTag(html, from);
  if (close < 0) return { name: '', closing, hidden: false, end: html.length };
  nameEnd.lastIndex = from;
  const until = Math.min(nameEnd.exec(html)?.index ?? close, close);
  const name = html.slice(from, until).toLowerCase();
  return { name, closing, hidden: !closing && isHidden(html.slice(until, close)), end: close + 1 };
}

/** Where a comment, a declaration or a processing instruction ends. */
function skipDeclaration(html: string, at: number): number {
  if (html.startsWith('<!--', at)) {
    if (html.startsWith('<!-->', at)) return at + 5;
    const end = html.indexOf('-->', at + 4);
    return end < 0 ? html.length : end + 3;
  }
  const end = html.indexOf('>', at);
  return end < 0 ? html.length : end + 1;
}

/** Follows which elements are open, and whether one of them hides what is in it. */
class Open {
  readonly #stack: { readonly name: string; readonly hides: boolean }[] = [];
  readonly #counts = new Map<string, number>();
  hiding = 0;

  push(name: string, hides: boolean): void {
    if (ENDS_ITSELF.has(name) && this.#stack.at(-1)?.name === name) this.#pop();
    if (this.#stack.length >= MAX_DEPTH) throw refusal('too_deep', `the page nests deeper than ${MAX_DEPTH} elements`);
    this.#stack.push({ name, hides });
    this.#counts.set(name, (this.#counts.get(name) ?? 0) + 1);
    if (hides) this.hiding += 1;
  }

  /** An end without a beginning closes nothing. */
  close(name: string): void {
    if ((this.#counts.get(name) ?? 0) === 0) return;
    while (this.#pop() !== name);
  }

  #pop(): string {
    const last = this.#stack.pop() as { readonly name: string; readonly hides: boolean };
    this.#counts.set(last.name, (this.#counts.get(last.name) as number) - 1);
    if (last.hides) this.hiding -= 1;
    return last.name;
  }
}

/** The text of one block as it is put together, and what kind of block it is. */
class Writer {
  #parts: string[] = [];
  level: number | undefined;
  inTitle = false;

  constructor(private readonly into: Collector) {}

  write(text: string): void {
    this.#parts.push(text);
  }

  flush(): void {
    const text = this.#parts.join('');
    this.#parts = [];
    if (this.inTitle) this.into.title ??= text.replace(/\s+/g, ' ').trim().slice(0, 300) || undefined;
    else this.into.add(text, this.level);
  }
}

function enter(tag: Tag, writer: Writer): void {
  if (BREAKS.has(tag.name)) writer.flush();
  if (tag.name === 'title') writer.inTitle = !tag.closing;
  if (/^h[1-6]$/.test(tag.name)) writer.level = tag.closing ? undefined : Number(tag.name[1]);
  if (tag.name === 'br') writer.write(' ');
  if (tag.name === 'td' || tag.name === 'th') writer.write(tag.closing ? ' | ' : ' ');
}

/** Behind the end of an element whose content is not read; the end of the page where it is never closed. */
function skipRaw(html: string, name: string, from: number, ends: Map<string, number>): number {
  // Once an end was looked for in vain it is not looked for again: a page full of openings stays one pass.
  if (ends.get(name) === -1) return html.length;
  const pattern = new RegExp(`</${name}(?=[\\s/>])`, 'gi');
  pattern.lastIndex = from;
  const found = pattern.exec(html);
  if (!found) {
    ends.set(name, -1);
    return html.length;
  }
  const end = html.indexOf('>', found.index);
  return end < 0 ? html.length : end + 1;
}

export async function readHtml(html: string, into: Collector): Promise<void> {
  const [open, writer, ends] = [new Open(), new Writer(into), new Map<string, number>()];
  let at = 0;
  while (at < html.length) {
    const next = html.indexOf('<', at);
    const until = next < 0 ? html.length : next;
    if (until > at && open.hiding === 0) writer.write(decodeEntities(html.slice(at, until)));
    if (into.pace.due(until - at + 16)) await into.pace.rest();
    if (next < 0) break;
    const sign = html[next + 1];
    if (sign === '!' || sign === '?') {
      at = skipDeclaration(html, next);
      continue;
    }
    const tag = readTag(html, next);
    if (!tag) {
      if (open.hiding === 0) writer.write('<');
      at = next + 1;
      continue;
    }
    at = tag.end;
    if (tag.name === '') break;
    if (open.hiding === 0 || BREAKS.has(tag.name)) enter(tag, writer);
    if (tag.closing) open.close(tag.name);
    else if (RAW.has(tag.name)) at = skipRaw(html, tag.name, tag.end, ends);
    else if (!VOID.has(tag.name)) {
      if (tag.hidden) into.hiddenParts += 1;
      open.push(tag.name, tag.hidden || AROUND.has(tag.name));
    }
    if (into.pace.due(tag.end - next)) await into.pace.rest();
  }
  writer.flush();
}
