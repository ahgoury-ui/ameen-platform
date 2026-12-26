/** Reads a PowerPoint file: its slides in the order they are shown, each a place of its own. */
import type { Collector } from '../../extract/blocks.js';
import { refused } from '../../reading/refused.js';
import { OfficeFile, isOn } from '../packed/package.js';
import { chosen } from '../packed/seen.js';
import { walk } from '../packed/xml.js';
import { Layouts } from './layout.js';
import type { Box } from './order.js';
import { Slide } from './shapes.js';

const MOST_SLIDES = 5000;

function slidesOf(file: OfficeFile): { readonly parts: readonly string[]; readonly size: Box } {
  const relations = file.relations(file.main);
  const parts: string[] = [];
  let size: Box = { left: 0, top: 0, right: Infinity, bottom: Infinity };
  walk(file.need(file.main), {
    open(name, given) {
      if (name === 'p:sldSz') size = { left: 0, top: 0, right: Number(given.get('cx')) || Infinity, bottom: Number(given.get('cy')) || Infinity };
      if (name !== 'p:sldId') return;
      const relation = relations.get(given.get('r:id') ?? '');
      if (relation?.type !== 'slide' || parts.length >= MOST_SLIDES) throw refused('malformed');
      parts.push(relation.part);
    },
    close: () => undefined,
  });
  return { parts, size };
}

/** What the speaker notes for himself and what others say of the slide are not on it. */
function countBeside(file: OfficeFile, slide: string, into: Collector): void {
  for (const { type, part } of file.relations(slide).values()) {
    const xml = type === 'notesSlide' || type === 'comments' ? file.text(part) : undefined;
    if (xml === undefined) continue;
    let [notes, reading, number] = [false, false, false];
    walk(xml, {
      open(name, given) {
        if (/:cm$/.test(name)) into.hiddenParts += 1;
        if (name === 'a:fld') number = given.get('type') === 'slidenum';
        reading = name === 'a:t' && !number;
      },
      close(name) {
        if (name === 'a:fld') number = false;
        reading = false;
      },
      text: (text) => void (notes ||= reading && text.trim() !== ''),
    });
    if (type === 'notesSlide' && notes) into.hiddenParts += 1;
  }
}

export async function readSlides(bytes: Uint8Array, into: Collector): Promise<void> {
  const file = new OfficeFile(bytes, 'slides');
  const { parts, size } = slidesOf(file);
  const layouts = new Layouts(file);
  for (const [index, part] of parts.entries()) {
    const xml = file.need(part);
    let shown = true;
    walk(xml, { open: (name, given) => void (name === 'p:sld' && given.has('show') && (shown = isOn(given.get('show')))), close: () => undefined });
    countBeside(file, part, into);
    if (!shown) {
      into.hiddenParts += 1;
      continue;
    }
    into.place = { kind: 'slide', number: index + 1 };
    const slide = new Slide(into, size, layouts.of(part));
    walk(xml, chosen(slide, into));
    slide.write();
  }
  // Pictures were counted where they stand on a slide.
  const before = into.pictures;
  file.countLeft(into);
  into.pictures = (before === 0 ? into.pictures : before) + layouts.written;
}
