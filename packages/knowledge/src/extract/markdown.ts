/** Reads Markdown and plain text, a line at a time. Links and pictures give their words, and never their address. */
import type { Collector } from './blocks.js';
import { decodeEntities } from './entities.js';

/** Without what stands between `<!--` and `-->`, and without tags. Lines stay lines. */
function withoutMarkup(text: string, into: Collector): string {
  let out = '';
  let at = 0;
  while (at < text.length) {
    const next = text.indexOf('<', at);
    if (next < 0) return out + text.slice(at);
    out += text.slice(at, next);
    if (text.startsWith('<!--', next)) {
      const end = text.indexOf('-->', next + 4);
      into.hiddenParts += 1;
      at = end < 0 ? text.length : end + 3;
    } else if (/^<\/?[A-Za-z]/.test(text.slice(next, next + 3))) {
      const end = text.indexOf('>', next);
      if (end < 0) return out + text.slice(next + 1);
      at = end + 1;
    } else {
      out += '<';
      at = next + 1;
    }
  }
  return out;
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
  // Raw HTML holding script or hidden parts is not Markdown's to carry: such a page is given as HTML.
  const lines = withoutMarkup(text.replace(/<(script|style|template)\b[^>]{0,300}>/gi, '<!--').replace(/<\/(script|style|template)\s{0,20}>/gi, '-->'), into).split('\n');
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
