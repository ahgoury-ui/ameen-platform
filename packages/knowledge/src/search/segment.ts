/**
 * The keyword index of one version of one source. A version never changes, so its segment does
 * not either: it is made once, kept in memory, and can never be out of date. Which segments a
 * search opens is decided before, from what is stored at that moment.
 *
 * What stands above a text is said of every part of it, and is noted once where it stands: a word
 * of the title for the source, a word of a heading for the passage. So the index grows with the
 * text and not with the lines under one title. Only what is said of people is noted twice.
 */
import type { TenantScope } from '@ameen/kernel';
import { Pace, type GiveWay } from '../common.js';
import type { Content } from '../library/shelf.js';
import { unitsOf } from '../chunk.js';
import { marksOf } from '../text/marks.js';
import type { Same } from '../text/same.js';
import { vocabularyOf, type Vocabulary } from '../text/near.js';
import { saidOfPeople } from '../text/whom.js';
import { figuresOf, termsOf } from '../text/words.js';
import { aboutOf, aboveOf } from './above.js';

/** What a word above a text is worth: it says what the text is about, but not that it answers. */
export const ABOVE = 0.75;

/** Where a word stands: in the title, in the headings of which passages, and in which parts. A part is a paragraph, or an item with the words before its list. */
export interface Said {
  title: boolean;
  readonly headings: number[];
  readonly units: number[];
  /** What each of those parts earns for it: nearly all for saying it once, a little more for saying it again. */
  readonly worth: number[];
}

export interface Segment {
  readonly content: Content;
  /** Parts of all passages together. */
  readonly units: number;
  /** The first part of each passage, and behind the last one the number of parts. */
  readonly firstUnit: readonly number[];
  readonly terms: ReadonlyMap<string, Said>;
  readonly vocabulary: Vocabulary;
  readonly characters: number;
}

export async function segmentOf(content: Content, same: Same, giveWay?: GiveWay): Promise<Segment> {
  const pace = new Pace(giveWay);
  const terms = new Map<string, Said>();
  const firstUnit = [0];
  const at = (term: string): Said => {
    let said = terms.get(term);
    if (!said) terms.set(term, (said = { title: false, headings: [], units: [], worth: [] }));
    return said;
  };
  let [characters, units] = [0, 0];
  const title = aboveOf([content.title], same);
  for (const term of [...title.plain, ...saidOfPeople(content.title)]) at(term).title = true;
  for (const [passage, { heading, text }] of content.passages.entries()) {
    const headings = aboveOf(heading.split(' › '), same);
    for (const term of new Set([...headings.plain, ...marksOf(heading), ...saidOfPeople(heading)])) at(term).headings.push(passage);
    for (const part of unitsOf(text)) {
      const counts = new Map<string, number>();
      for (const term of termsOf(part)) counts.set(term, (counts.get(term) ?? 0) + 1);
      for (const sign of [...marksOf(part), ...figuresOf(part), ...saidOfPeople(part)]) counts.set(sign, 1);
      const own = new Set(counts.keys());
      for (const above of [title, headings]) for (const term of aboutOf(above, own)) if (!counts.has(term)) counts.set(term, 0);
      for (const [term, count] of counts) {
        const place = at(term);
        place.units.push(units);
        place.worth.push(count === 0 ? ABOVE : 0.9 + (0.1 * (count - 1)) / count);
      }
      units += 1;
      // An item is read with the words before its list, however often they are repeated.
      if (pace.due(part.length)) await pace.rest();
    }
    firstUnit.push(units);
    characters += heading.length + text.length;
  }
  return { content, terms, units, firstUnit, vocabulary: vocabularyOf(terms.keys()), characters };
}

interface Kept {
  readonly same: Same;
  readonly segment: Promise<Segment | undefined>;
  characters: number;
  usedAt: number;
}

const IDLE_MS = 15 * 60_000;

/** Segments in memory, by tenant, source and version. Read from the tenant's own storage, whatever the key says. */
export class Segments {
  readonly #kept = new Map<string, Kept>();
  #characters = 0;

  constructor(private readonly most: number, private readonly now: () => number, private readonly giveWay?: GiveWay) {}

  async get(scope: TenantScope, source: string, version: string, same: Same, read: () => Promise<Content | undefined>): Promise<Segment | undefined> {
    const key = `${scope.tenantId}/${source}/${version}`;
    const found = this.#kept.get(key);
    // Which words mean the same decides what a heading names, so a change of them makes the index again.
    if (found && found.same !== same) this.#drop(key);
    else if (found) {
      // The most recently used stands last.
      this.#kept.delete(key);
      this.#kept.set(key, found);
      found.usedAt = this.now();
      return found.segment;
    }
    const kept: Kept = { same, characters: 0, usedAt: this.now(), segment: read().then((content) => content && segmentOf(content, same, this.giveWay)) };
    this.#kept.set(key, kept);
    try {
      const segment = await kept.segment;
      if (!segment) this.#drop(key);
      else if (this.#kept.get(key) === kept) {
        kept.characters = segment.characters;
        this.#characters += segment.characters;
        this.#trim(key);
      }
      return segment;
    } catch (error) {
      this.#drop(key);
      throw error;
    }
  }

  /** Forgets what this tenant does not use any more. */
  keepOnly(tenantId: string, keys: ReadonlySet<string>): void {
    for (const key of this.#kept.keys()) if (key.startsWith(`${tenantId}/`) && !keys.has(key.slice(tenantId.length + 1))) this.#drop(key);
  }

  #drop(key: string): void {
    this.#characters -= this.#kept.get(key)?.characters ?? 0;
    this.#kept.delete(key);
  }

  #trim(latest: string): void {
    const idle = this.now() - IDLE_MS;
    for (const [key, { usedAt }] of [...this.#kept]) {
      if (key === latest || (this.#characters <= this.most && usedAt > idle)) continue;
      this.#drop(key);
    }
  }
}
