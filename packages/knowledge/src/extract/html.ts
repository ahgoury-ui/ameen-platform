/**
 * Reads the visible text of a page. The reader is written by hand: it goes over the page once,
 * runs nothing, fetches nothing and follows nothing. What a visitor would not see is left out:
 * comments, scripts, styles, and whatever the page itself marks as hidden, makes too faint or too
 * small to read, or moves off the screen; and so is what cannot be told with certainty.
 * A page can also hide text by rules in a style sheet, which are not read here; that is one reason
 * why a person looks at the text before it is used.
 */
import type { Collector } from './blocks.js';
import { decodeEntities } from './entities.js';
import { BREAKS, Open, RAW, readTag, skipDeclaration, skipRaw } from './tags.js';
import { Writer } from './writer.js';

/** What stands around a page's content. */
const AROUND = new Set(['nav', 'footer', 'button', 'dialog', 'datalist']);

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
    if (tag.end < 0) {
      // The rest of the page stands in a tag that never ends.
      into.hiddenParts += 1;
      break;
    }
    at = tag.end;
    if (open.hiding === 0 || BREAKS.has(tag.name) || tag.name === 'td' || tag.name === 'th') writer.enter(tag, BREAKS.has(tag.name));
    if (tag.closing) open.close(tag.name);
    else if (RAW.has(tag.name)) at = skipRaw(html, tag.name, tag.end, ends);
    else {
      if (tag.hidden) into.hiddenParts += 1;
      open.open(tag.name, tag.hidden || AROUND.has(tag.name));
    }
    if (into.pace.due(tag.end - next)) await into.pace.rest();
  }
  writer.end();
}
