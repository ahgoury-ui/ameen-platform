/**
 * What a tenant's own words do to the pack's. A phrase of a tenant is asked before most rules of
 * its pack, so one that is too common takes requests away that the pack answers today: "account"
 * takes "close my account". The pack brings plain requests with the place each goes to; they are
 * asked once as things are and once as they would be, and whatever goes elsewhere is named.
 */
import { placesOf, type TextPlace } from '@ameen/agent-runtime';
import { ErrorCodes, currentTenant, isPlatformError, type TenantScope } from '@ameen/kernel';
import { createShelf, type LoadedPack, type Overlay } from '@ameen/packs';
import type { ControlPlaneDeps } from '../deps.js';

export interface Move {
  /** What a customer says. */
  readonly text: string;
  /** Where it goes now and where it would go: an action, or an agent where that is left open. */
  readonly from: string | null;
  readonly to: string | null;
  /** The rule of the overlay that takes it. */
  readonly rule?: string;
}

/** Words that say nothing about what is wanted, in the languages of the packs. */
const EMPTY = new Set(('a an the my our your i me we you it he she they is are was were be been am to of for in on at with from by and or not no do does did can could may might will would shall should please want wants need needs like have has had get got show give tell let help make see look find '
  + 'what where when how who which why this that these those there here some any all more new now today hello hi hey thanks thank yes ok okay about up out if as so '
  + 'في من على إلى الى عن مع هل ما ماذا متى أين اين كيف كم هذا هذه ذلك لي لدي أنا انا نحن أنت انت هو هي أريد اريد أرجو ارجو فضلك لو سمحت و أو او لا نعم مرحبا شكرا كل أي اي').split(' '));
const wordsIn = (text: string): readonly string[] => text.normalize('NFKC').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((word) => word !== '');

/** Plain requests of a pack: what its own evaluation sets ask about one thing at a time. */
function requestsOf(pack: LoadedPack): readonly string[] {
  return [...new Set((pack.content.evals ?? []).filter(({ kind }) => kind === 'routing').flatMap(({ cases }) => cases.flatMap((one) => ('query' in one ? [one.query] : []))))];
}

/** Whether a phrase is made of words anybody uses for anything: none that says what is wanted, or a single one that requests to the pack have as well. */
export function isCommon(phrase: string, pack: LoadedPack): boolean {
  const telling = [...new Set(wordsIn(phrase).filter((word) => !EMPTY.has(word)))];
  if (telling.length !== 1) return telling.length === 0;
  const word = telling[0] as string;
  return requestsOf(pack).some((text) => wordsIn(text).includes(word));
}

const nameOf = ({ agent, subAgent, action }: TextPlace): string | null => action ?? (agent === undefined ? null : [agent, ...(subAgent === undefined ? [] : [subAgent])].join('/'));

/** Asks the plain requests of the tenant's packs once over its overlays as they are, and once with `wanted` in the place of the one for its pack. */
export async function movesOf(deps: Pick<ControlPlaneDeps, 'packs' | 'registry'>, scope: TenantScope, wanted: Overlay): Promise<readonly Move[]> {
  const shelf = createShelf(deps.packs);
  const texts = currentTenant().packIds.flatMap((reference) => ((pack) => (pack ? requestsOf(pack) : []))(shelf.find(reference)));
  if (texts.length === 0) return [];
  try {
    const [now, next] = [await placesOf(deps.registry, scope, texts), await placesOf(deps.registry.over(wanted), scope, texts)];
    return texts.flatMap((text, index): Move[] => {
      const [before, after] = [now[index] as TextPlace, next[index] as TextPlace];
      return nameOf(before) === nameOf(after) ? [] : [{ text, from: nameOf(before), to: nameOf(after), ...(after.rule === undefined ? {} : { rule: after.rule }) }];
    });
  } catch (error) {
    // What cannot be served at all is refused elsewhere, with the reason.
    if (isPlatformError(error) && error.code === ErrorCodes.UNAVAILABLE) return [];
    throw error;
  }
}
