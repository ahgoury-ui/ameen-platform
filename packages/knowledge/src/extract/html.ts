/**
 * Reads the visible text of a page. The reader is written by hand: it goes over the page once,
 * runs nothing, fetches nothing and follows nothing. What a visitor would not see is left out:
 * comments, scripts, styles, and whatever the page itself marks as hidden, makes too faint or too
 * small to read, or moves off the screen; and so is what cannot be told with certainty.
 * Rules in the page's own style sheets are read as far as they are plain (`sheets.ts`). Whatever
 * else can hide text is counted, and a person looks at the text before it is used.
 */
import type { Collector } from './blocks.js';
import { Sheets } from './sheets.js';
import { decodeEntities } from './entities.js';
import { BREAKS, Open, RAW, STRUCK, readTag, skipDeclaration, skipRaw } from './tags.js';
import { Writer } from './writer.js';

/** What stands around a page's content. */
const AROUND = new Set(['nav', 'footer', 'button', 'dialog', 'datalist']);

/** The style sheets of a page, wherever in it they stand: a rule at its end holds for its beginning. */
async function sheetsOf(html: string, { pace }: Collector): Promise<Sheets> {
  const [sheets, ends] = [new Sheets(), new Map<string, number>()];
  let at = html.indexOf('<');
  while (at >= 0) {
    const sign = html[at + 1];
    const tag = sign === '!' || sign === '?' ? undefined : readTag(html, at);
    if (tag && tag.end < 0) break;
    let next = tag?.end ?? (sign === '!' || sign === '?' ? skipDeclaration(html, at) : at + 1);
    if (tag?.unread) sheets.unread += 1;
    if (tag && tag.colours !== '') sheets.colours.add(tag.colours);
    if (tag && !tag.closing && RAW.has(tag.name)) {
      next = skipRaw(html, tag.name, tag.end, ends);
      if (tag.name === 'style') await sheets.read(html.slice(tag.end, next).replace(/<\/style(?=[\s/>])[^]*$/i, ''), pace);
      // A drawing may bring rules for the whole page.
      else if ((tag.name === 'svg' || tag.name === 'noscript') && /<(?:style|link)/i.test(html.slice(tag.end, next))) sheets.unread += 1;
    }
    if (pace.due(next - at)) await pace.rest();
    at = html.indexOf('<', next);
  }
  if (sheets.colours.unknown) sheets.unread += 1;
  return sheets;
}

export async function readHtml(html: string, into: Collector): Promise<void> {
  const [open, writer, ends] = [new Open(), new Writer(into), new Map<string, number>()];
  const sheets = await sheetsOf(html, into);
  into.unreadStyles += sheets.unread;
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
      const hidden = tag.hidden || STRUCK.has(tag.name) || sheets.hide(tag.name, tag.id, tag.classes);
      if (hidden) into.hiddenParts += 1;
      open.open(tag.name, hidden || AROUND.has(tag.name));
    }
    if (into.pace.due(tag.end - next)) await into.pace.rest();
  }
  writer.end();
}
