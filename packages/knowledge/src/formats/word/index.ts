/**
 * Reads a Word file. It has no pages: where one ends is decided by each program that shows it, so
 * its headings say where a text stands and no page is named.
 */
import type { Collector } from '../../extract/blocks.js';
import { OfficeFile, isOn, unshaped } from '../packed/package.js';
import { Joined } from '../../text/raised.js';
import { chosen, isColour, sight } from '../packed/seen.js';
import { walk } from '../packed/xml.js';
import { Body, type Around } from './body.js';
import { Numbers } from './numbers.js';
import { Styles, isTiny, lookOf, type Look } from './styles.js';

/** The notes of a file by their numbers. Each is read when the text names it: one that no text names is not shown. */
function notesOf(file: OfficeFile, kind: 'footnote' | 'endnote', styles: Styles, into: Collector): Map<string, string> {
  const notes = new Map<string, string>();
  const xml = file.text(file.related(file.main, `${kind}s`));
  if (xml === undefined) return notes;
  let [id, text, reading, left]: [string | undefined, Joined, boolean, number] = [undefined, new Joined(), false, 0];
  let [look, inLook]: [Look, boolean] = [{}, false];
  walk(xml, {
    open(name, given) {
      if (left > 0 || name === 'w:del' || name === 'w:moveFrom') left += 1;
      else if (name === 'w:r') look = {};
      else if (name === 'w:rPr') inLook = true;
      else if (inLook) look = { ...look, ...(name === 'w:rStyle' ? styles.get(given.get('w:val')).look : lookOf(name, given)) };
      else if (name === `w:${kind}` && (given.get('w:type') ?? 'normal') === 'normal') [id, text] = [given.get('w:id'), new Joined()];
      else if (name === 'w:t') reading = true;
      else if (name === 'w:p' || name === 'w:tab' || name === 'w:br') text.add(' ');
    },
    close(name) {
      if (left > 0) left -= 1;
      else if (name === 'w:t') reading = false;
      else if (name === 'w:rPr') inLook = false;
      else if (name === `w:${kind}` && id !== undefined) {
        notes.set(id, unshaped(text.take()));
        id = undefined;
      }
    },
    text(part) {
      if (!reading || left > 0) return;
      if (part.trim() !== '' && (look.hidden || look.struck || isTiny(look) || sight(look.colour, look.ground ?? 'FFFFFF') === 'hidden')) into.hiddenParts += 1;
      else text.add(part, look.stand);
    },
  });
  return notes;
}

interface Frame {
  /** Parts that stand at the head or foot of pages, and whether pages show them. */
  readonly around: { readonly id: string; readonly shown: boolean }[];
  readonly page: string | undefined;
}

/** What is known of the pages only at the end of the file, and is needed before its text. */
function frameOf(file: OfficeFile, xml: string): Frame {
  const settings = file.text(file.related(file.main, 'settings'));
  const has = (part: string | undefined, name: string): boolean => {
    let found = false;
    if (part !== undefined) walk(part, { open: (one, given) => void (one === name && (found = isOn(given.get('w:val')))), close: () => undefined });
    return found;
  };
  const [even, behind] = [has(settings, 'w:evenAndOddHeaders'), has(settings, 'w:displayBackgroundShape')];
  const around: Frame['around'][number][] = [];
  let page: string | undefined;
  let [section, first]: [{ id: string; type: string }[], boolean] = [[], false];
  walk(xml, {
    open(name, given) {
      if (name === 'w:background' && behind) page = isColour(given.get('w:color')) ? given.get('w:color') : '?';
      else if (name === 'w:sectPr') [section, first] = [[], false];
      else if (name === 'w:headerReference' || name === 'w:footerReference') section.push({ id: given.get('r:id') ?? '', type: given.get('w:type') ?? 'default' });
      else if (name === 'w:titlePg') first = isOn(given.get('w:val'));
    },
    close(name) {
      if (name === 'w:sectPr') for (const { id, type } of section) around.push({ id, shown: type === 'default' || (type === 'first' ? first : even) });
    },
  });
  return { around, page };
}

export async function readWord(bytes: Uint8Array, into: Collector): Promise<void> {
  const file = new OfficeFile(bytes, 'word');
  const xml = file.need(file.main);
  const { around, page } = frameOf(file, xml);
  const styles = new Styles(file);
  const notes = { footnote: notesOf(file, 'footnote', styles, into), endnote: notesOf(file, 'endnote', styles, into) };
  const numbers = new Numbers(file, styles);
  const beside: Around = {
    styles,
    numbers,
    page,
    note(kind, id) {
      const text = notes[kind].get(id) ?? '';
      notes[kind].delete(id);
      return text;
    },
  };
  const relations = file.relations(file.main);
  const read = new Set<string>();
  // What stands on every page is said once, before the text it holds for.
  for (const { id, shown } of around) {
    const part = relations.get(id)?.part;
    const text = part === undefined || read.has(part) ? undefined : file.text(part);
    if (part !== undefined) read.add(part);
    if (text === undefined) continue;
    if (shown) walk(text, chosen(new Body(into, beside), into));
    else into.hiddenParts += 1;
  }
  walk(xml, chosen(new Body(into, beside), into));
  into.hiddenParts += notes.footnote.size + notes.endnote.size + commentsIn(file);
  into.unreadStyles += numbers.untold;
  file.countLeft(into);
}

function commentsIn(file: OfficeFile): number {
  let count = 0;
  const xml = file.text(file.related(file.main, 'comments'));
  if (xml !== undefined) walk(xml, { open: (name) => void (name === 'w:comment' && (count += 1)), close: () => undefined });
  return count;
}
