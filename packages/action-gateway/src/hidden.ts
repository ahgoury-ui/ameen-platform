/**
 * Masking and mapping together. Mask rules name places in the result of an action; a result
 * mapping decides what is put in those places, and could put the same value somewhere else as
 * well. Two things keep a masked value masked however the result is mapped: the rules are applied
 * to the system's answer before it is mapped and to the mapped result after (see ./execute.ts), and
 * a mapping that reads the source of a masked place into a place no rule covers is not accepted.
 */
import { invalid } from './common.js';
import type { Mapping } from './mapping.js';
import type { Masks } from './mask.js';

type Path = readonly string[];

/** Whether two pointers can name the same place, or one a place inside the other. `*` stands for any one token. */
const meets = (left: Path, right: Path): boolean => left.slice(0, Math.min(left.length, right.length)).every((token, index) => token === right[index] || token === '*' || right[index] === '*');

/** Whether a mask rule hides the place, or something the place is inside of. */
const covers = (mask: Path, place: Path): boolean => mask.length <= place.length && mask.every((token, index) => token === '*' || token === place[index]);

const sourcesOf = (rule: Mapping[number]): readonly Path[] => (rule.from ? [rule.from] : (rule.template ?? []).filter((part): part is Path => typeof part !== 'string'));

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
  return hidden;
}

/**
 * `validation_failed` when the mapping would carry a value out past its mask: some rule reads what
 * fills a masked place, or something around it, and writes it where no mask rule applies.
 */
export function checkMaskedSources(mapping: Mapping, masks: Masks): void {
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
