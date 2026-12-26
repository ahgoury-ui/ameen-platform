/**
 * The keyword index of one version of one source. A version never changes, so its segment does
 * not either: it is made once, kept in memory, and can never be out of date. Which segments a
 * search opens is decided before, from what is stored at that moment.
 */
import type { TenantScope } from '@ameen/kernel';
import { Pace, type GiveWay } from '../common.js';
import type { Content } from '../library/shelf.js';
import { termsOf } from '../text/words.js';

/** A word in a heading says what a passage is about, but not that it answers. */
const IN_HEADING = 0.75;

export interface Posting {
  readonly passage: number;
  readonly count: number;
  readonly heading: boolean;
}

export interface Segment {
  readonly content: Content;
  readonly terms: ReadonlyMap<string, readonly Posting[]>;
  readonly characters: number;
}

export async function segmentOf(content: Content, giveWay?: GiveWay): Promise<Segment> {
  const pace = new Pace(giveWay);
  const terms = new Map<string, Posting[]>();
  let characters = 0;
  for (const [passage, { heading, text }] of content.passages.entries()) {
    const counts = new Map<string, number>();
    for (const term of termsOf(text)) counts.set(term, (counts.get(term) ?? 0) + 1);
    const above = termsOf(`${content.title} ${heading}`).filter((term) => !counts.has(term));
    for (const [term, count] of [...counts, ...[...new Set(above)].map((term) => [term, 0] as const)]) {
      const list = terms.get(term) ?? [];
      list.push({ passage, count, heading: count === 0 });
      terms.set(term, list);
    }
    characters += heading.length + text.length;
    if (pace.due(heading.length + text.length)) await pace.rest();
  }
  return { content, terms, characters };
}

/** How much of a word's weight a passage earns: nearly all by holding it once, a little more by saying it again. */
export const earned = ({ count, heading }: Posting): number => (heading ? IN_HEADING : 0.9 + (0.1 * (count - 1)) / count);

interface Kept {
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

  async get(scope: TenantScope, source: string, version: string, read: () => Promise<Content | undefined>): Promise<Segment | undefined> {
    const key = `${scope.tenantId}/${source}/${version}`;
    const found = this.#kept.get(key);
    if (found) {
      // The most recently used stands last.
      this.#kept.delete(key);
      this.#kept.set(key, found);
      found.usedAt = this.now();
      return found.segment;
    }
    const kept: Kept = { characters: 0, usedAt: this.now(), segment: read().then((content) => content && segmentOf(content, this.giveWay)) };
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
