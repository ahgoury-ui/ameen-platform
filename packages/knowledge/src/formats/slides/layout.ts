/** Where the boxes of a slide stand that take their place from its layout, or from the master of that. */
import type { OfficeFile } from '../packed/package.js';
import { walk } from '../packed/xml.js';
import type { Box } from './order.js';

interface Place {
  readonly type: string;
  readonly index: string;
  box: Box | undefined;
}
/** Kinds of box that stand for each other between a slide, its layout and its master. */
const same = (type: string): string => (type === 'ctrTitle' ? 'title' : type === 'subTitle' || type === 'obj' || type === '' ? 'body' : type);

export class Layouts {
  readonly #read = new Map<string, readonly Place[]>();

  readonly #masters = new Map<string, string | undefined>();
  /** Layouts with words of their own. */
  written = 0;

  constructor(private readonly file: OfficeFile) {}

  #masterOf(layout: string): string | undefined {
    if (!this.#masters.has(layout)) this.#masters.set(layout, this.file.related(layout, 'slideMaster'));
    return this.#masters.get(layout);
  }

  /** The places of one layout. What is written on it for every slide that uses it is seen and not read. */
  #placesIn(part: string): readonly Place[] {
    const known = this.#read.get(part);
    if (known) return known;
    const places: Place[] = [];
    this.#read.set(part, places);
    const xml = this.file.text(part);
    if (xml === undefined) return places;
    let [place, numbers, inText, words]: [Place | undefined, number[], boolean, boolean] = [undefined, [], false, false];
    walk(xml, {
      open(name, given) {
        if (name === 'p:sp') [place, numbers] = [undefined, []];
        else if (name === 'p:ph') places.push((place = { type: given.get('type') ?? '', index: given.get('idx') ?? '', box: undefined }));
        else if (name === 'a:off') numbers = [Number(given.get('x')), Number(given.get('y'))];
        else if (name === 'a:ext' && given.has('cx') && place) {
          const [x = 0, y = 0] = numbers;
          place.box ??= { left: x, top: y, right: x + Number(given.get('cx')), bottom: y + Number(given.get('cy')) };
        } else if (name === 'a:t') inText = true;
      },
      close(name) {
        if (name === 'p:sp') place = undefined;
        if (name === 'a:t') inText = false;
      },
      text: (text) => void (words ||= inText && place === undefined && /[\p{L}\p{N}]/u.test(text)),
    });
    if (words) this.written += 1;
    return places;
  }

  /** The place a slide's box has by its kind and number. */
  of(slide: string): (type: string, index: string) => Box | undefined {
    const layout = this.file.related(slide, 'slideLayout');
    const master = layout === undefined ? undefined : this.#masterOf(layout);
    const [near, far] = [layout, master].map((part) => (part === undefined ? [] : this.#placesIn(part)));
    // The first of each kind and number.
    const byKind = (places: readonly Place[] = []): ReadonlyMap<string, Place> => new Map([...places].reverse().map((one) => [same(one.type), one]));
    const numbered = new Map([...(near ?? [])].reverse().map((one) => [one.index, one]));
    const [nearKinds, farKinds] = [byKind(near), byKind(far)];
    return (type, index) => {
      const named = index === '' ? nearKinds.get(same(type)) : numbered.get(index);
      return named?.box ?? farKinds.get(same(named?.type ?? type))?.box;
    };
  }
}
