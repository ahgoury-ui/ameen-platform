/**
 * Masking and mapping together. Mask rules name places in the result of an action; a result
 * mapping decides what is put in those places, and could put the same value somewhere else as
 * well. Two things keep a masked value masked however the result is mapped. A value that a rule
 * names in the system's answer is hidden there and stays hidden wherever the mapping carries it
 * (./mask.ts). And when a system names a field differently, so that the rule matches only what
 * was mapped, a mapping that also reads the source of that place into a place no rule covers is
 * not accepted: that is what this file checks, from the rules alone, before anything is fetched.
 */
import { invalid } from './common.js';
import type { Mapping } from './mapping.js';
import type { Masks } from './mask.js';

type Path = readonly string[];

/** A token that can stand for more than one place: `*` in a mask rule, and `-` where a mapping appends to a list, at a position nobody can tell beforehand. */
const open = (token: string | undefined): boolean => token === '*' || token === '-';

/** Whether two pointers can name the same place, or one a place inside the other. */
const meets = (left: Path, right: Path): boolean => left.slice(0, Math.min(left.length, right.length)).every((token, index) => token === right[index] || open(token) || open(right[index]));

/** Whether a mask rule hides the place, or something the place is inside of. */
const covers = (mask: Path, place: Path): boolean => mask.length <= place.length && mask.every((token, index) => token === '*' || token === place[index]);

const sourcesOf = (rule: Mapping[number]): readonly Path[] => (rule.from ? [rule.from] : (rule.template ?? []).filter((part): part is Path => typeof part !== 'string'));

/** The rules with those for the items of a list written out: `*` stands for the item, on both sides. */
function written(mapping: Mapping, to: Path = [], from: Path = []): Mapping {
  return mapping.flatMap((rule): Mapping => {
    const place = [...to, ...rule.to];
    if (rule.each) return written(rule.each, [...place, '*'], [...from, ...(rule.from ?? []), '*']);
    if (rule.from) return [{ to: place, from: [...from, ...rule.from] }];
    return [{ ...rule, to: place, ...(rule.template ? { template: rule.template.map((part) => (typeof part === 'string' ? part : [...from, ...part])) } : {}) }];
  });
}

/** Where in the system's answer the values of masked places come from. */
function hiddenSources(mapping: Mapping, masks: Masks): readonly Path[] {
  const hidden: Path[] = [];
  for (const mask of masks) {
    for (const rule of mapping) {
      if (!meets(mask.path, rule.to)) continue;
      // A rule that fills a place above the masked one is the source of the part the mask names.
      const deeper = mask.path.slice(rule.to.length);
      for (const source of sourcesOf(rule)) hidden.push(rule.from ? [...source, ...deeper] : source);
    }
  }
  // What a rule names in the system's answer as well is hidden there, and stays so wherever it is carried: nothing to refuse.
  return hidden.filter((source) => !masks.some((mask) => covers(mask.path, source)));
}

/**
 * `validation_failed` when the mapping would carry a value out past its mask: some rule reads what
 * fills a masked place, or something around it, and writes it where no mask rule applies.
 */
export function checkMaskedSources(rules: Mapping, masks: Masks): void {
  const mapping = written(rules);
  const hidden = hiddenSources(mapping, masks);
  for (const rule of mapping) {
    for (const source of sourcesOf(rule)) {
      for (const secret of hidden) {
        if (!meets(source, secret)) continue;
        // A copy of something larger than the secret carries the secret inside it, at the same place below.
        const place = rule.from && source.length < secret.length ? [...rule.to, ...secret.slice(source.length)] : rule.to;
        if (!masks.some((mask) => covers(mask.path, place))) throw invalid('mapping_reads_masked_field');
      }
    }
  }
}
