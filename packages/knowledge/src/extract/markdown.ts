/** Reads Markdown and plain text, a line at a time. Links and pictures give their words, and never their address. */
import type { Collector } from './blocks.js';
import { decodeEntities } from './entities.js';
import { Open, RAW, readTag, skipDeclaration, skipRaw } from './tags.js';

/** Without tags, comments and scripts, and without what a tag hides: HTML in Markdown is a part of the page like any other. Lines stay lines. */
async function withoutMarkup(text: string, into: Collector): Promise<string> {
  const [out, open, ends]: [string[], Open, Map<string, number>] = [[], new Open(), new Map()];
  const write = (part: string): void => void out.push(open.hiding === 0 ? part : part.replace(/[^\n]+/g, ''));
  let at = 0;
  while (at < text.length) {
    const next = text.indexOf('<', at);
    if (next < 0) break;
    write(text.slice(at, next));
    if (into.pace.due(next - at + 16)) await into.pace.rest();
    const tag = readTag(text, next);
    if (text.startsWith('<!--', next)) {
      into.hiddenParts += 1;
      at = skipDeclaration(text, next);
    } else if (!tag || tag.end < 0) {
      // Not a tag, or one that never ends: then the rest holds no other either.
      write(tag ? text.slice(next + 1) : '<');
      at = tag ? text.length : next + 1;
    } else {
      at = tag.end;
      if (tag.closing) open.close(tag.name);
      else if (RAW.has(tag.name)) {
        into.hiddenParts += 1;
        at = skipRaw(text, tag.name, tag.end, ends);
      } else {
        if (tag.hidden) into.hiddenParts += 1;
        open.open(tag.name, tag.hidden);
      }
      if (into.pace.due(tag.end - next)) await into.pace.rest();
    }
  }
  write(text.slice(at));
  return out.join('');
}

const inline = (line: string): string => decodeEntities(line
  .replace(/!?\[([^[\]]{0,1000})\](?:\([^()\s]{0,2048}(?:\s+"[^"]{0,300}")?\)|\[[^[\]]{0,200}\])/g, '$1')
  .replace(/(\*\*|__|~~|`)/g, '').replace(/(^|[\s(])[*_](?=\S)/g, '$1').replace(/(\S)[*_](?=[\s).,;:!?]|$)/g, '$1').replace(/\\([\\`*_{}[\]()#+.!|-])/g, '$1'));

/** `## Title ##` is the same as `## Title`. */
function withoutEnd(title: string): string {
  let end = title.length;
  while (title[end - 1] === '#') end -= 1;
  return title.slice(0, end);
}

/** Paragraphs are apart by an empty line; list items and rows of a table are blocks of their own. */
export async function readMarkdown(text: string, into: Collector): Promise<void> {
  const lines = (await withoutMarkup(text, into)).split('\n');
  let paragraph: string[] = [];
  const flush = (): void => {
    if (paragraph.length > 0) into.add(paragraph.join(' '));
    paragraph = [];
  };
  let fenced = false;
  for (const line of lines) {
    if (into.pace.due(line.length + 8)) await into.pace.rest();
    const bare = line.trim();
    if (/^(```|~~~)/.test(bare)) {
      flush();
      fenced = !fenced;
      continue;
    }
    if (fenced) {
      into.add(line);
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(bare);
    if (heading) {
      flush();
      const words = inline(withoutEnd(heading[2] as string));
      into.title ??= heading[1] === '#' ? words.trim().slice(0, 300) || undefined : undefined;
      into.add(words, (heading[1] as string).length);
    } else if (bare === '' || /^([-*_])(?:\s*\1){2,}$/.test(bare.slice(0, 200)) || /^\[[^\]]{1,200}\]:\s/.test(bare)) flush();
    else if (/^\|/.test(bare)) {
      flush();
      if (!/^[|\s:-]+$/.test(bare)) into.add(inline(bare.replace(/^\||\|$/g, '')));
    } else if (/^(?:[-*+]|\d{1,3}[.)])\s+/.test(bare)) {
      flush();
      paragraph.push(inline(bare.replace(/^(?:[-*+]|\d{1,3}[.)])\s+/, '')));
    } else paragraph.push(inline(bare.replace(/^>+\s?/, '')));
  }
  flush();
}

export async function readPlain(text: string, into: Collector): Promise<void> {
  let paragraph: string[] = [];
  for (const line of `${text}\n`.split('\n')) {
    if (into.pace.due(line.length + 8)) await into.pace.rest();
    if (line.trim() !== '') paragraph.push(line);
    else if (paragraph.length > 0) {
      into.add(paragraph.join(' '));
      paragraph = [];
    }
  }
  if (paragraph.length > 0) into.add(paragraph.join(' '));
}
