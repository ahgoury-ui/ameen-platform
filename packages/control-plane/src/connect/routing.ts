/**
 * What a tenant's own words do to the pack's. The packs' own rules come first in any case, and
 * their patterns too, unless they take the very words of the phrase for an action already. What no
 * rule or pattern of a pack knows is left to the phrase, so one that is too common still takes
 * requests that are meant otherwise: "my card" takes "stop my card" where a pack does not read that
 * language well. The pack brings plain requests in each of its languages; they are asked once as
 * things are and once as they would be, and whatever goes elsewhere is named. Decision 0072.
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
  + 'في من على إلى عن مع هل ما ماذا متى أين كيف كم هذا هذه ذلك تلك لي لك لدي أنا نحن أنت هو هي أريد نريد أرجو فضلك لو سمحت سمحتم ممكن و أو ثم لا نعم مرحبا أهلا سلام السلام عليكم شكرا كل أي بعض عندي عندك عندكم عندنا معي معك معكم حق حقي تبع بتاع بتاعي مال '
  // As people write it: the Gulf, Egypt, the Levant, the Maghreb.
  + 'أبغى أبغا أبي أبا ابغي نبغى نبي ودي حاب حابب حابة بدي بدنا بدك عايز عايزة عاوز عاوزة نفسي بغيت باغي أحتاج محتاج محتاجة لازم أقدر تقدر تقدرون أستطيع إيش ايش وش شو شنو ايه ليه ليش لماذا وين فين هون هنا هناك اللي الذي التي الحين الان الآن دلوقتي هلق هلأ توا اليوم النهارده النهاردة بكرة بكرا غدا أمس مبارح '
  + 'كام قد شلون إزاي ازاي كيفية عطني عطيني اعطني أعطني أعطيني هات جيب جيبلي وريني ورني أرني فرجيني اعرض أشوف شوف أعرف قل قولي قلي خبرني أخبرني ساعدني ساعدوني مساعدة تكفى تكفون الله يا طيب تمام أيوه ايوة بس يعني برضه كمان أيضا جديد جديدة آخر مرة شي شيء حاجة').split(' ').map(plainly));
/** An Arabic word without what is written in more than one way, joined to it, or says whose it is: `وبطاقتي`, `البطاقة` and `بطاقه` are one word. Rough on purpose: it only makes more words the same. */
function plainly(word: string): string {
  if (!/\p{Script=Arabic}/u.test(word)) return word;
  const written = word.replace(/[\p{M}\u0640]/gu, '').replace(/[أإآٱ]/g, 'ا').replace(/ى/g, 'ي').replace(/ؤ/g, 'و').replace(/ئ/g, 'ي');
  const bare = written.replace(/^(?:وال|فال|بال|كال|لل|ال|[وفبل](?=.{4}))(?=.{2})/u, '').replace(/(?<=.{3})(?:تي|تك|تنا|تكم|ته|تها)$/u, 'ه').replace(/(?<=.{3})(?:نا|كم|ها|ي|ك)$/u, '');
  return bare.replace(/(?<=.{2})ه$/u, '');
}
const wordsIn = (text: string): readonly string[] => text.normalize('NFKC').toLowerCase().replace(/[\u064b-\u065f\u0670\u0640]/g, '').split(/[^\p{L}\p{N}]+/u).filter((word) => word !== '').map(plainly);

/** Plain requests of a pack: what its own evaluation sets ask about one thing at a time, and have a place for. One that says only that no document answers it belongs to nobody yet. */
function requestsOf(pack: LoadedPack): readonly string[] {
  return [...new Set((pack.content.evals ?? []).filter(({ kind }) => kind === 'routing').flatMap(({ cases }) => cases.flatMap((one) => ('query' in one && !('noDocument' in one) ? [one.query] : []))))];
}

const known = new WeakMap<LoadedPack, ReadonlySet<string>>();
/** The words of a pack: of those requests, and of the names of its actions in each language. */
function wordsOf(pack: LoadedPack): ReadonlySet<string> {
  const found = known.get(pack) ?? new Set([...requestsOf(pack), ...(pack.content.actions ?? []).flatMap(({ title }) => Object.values(title))].flatMap(wordsIn));
  known.set(pack, found);
  return found;
}

/** Whether a phrase is made of words anybody uses for anything: none that says what is wanted, or a single one that is a word of the pack as well. */
export function isCommon(phrase: string, pack: LoadedPack): boolean {
  const telling = [...new Set(wordsIn(phrase).filter((word) => !EMPTY.has(word)))];
  if (telling.length !== 1) return telling.length === 0;
  return wordsOf(pack).has(telling[0] as string);
}

/** Where the rule of a phrase stands: behind the packs' rules, or behind their patterns as well. `answered`: a rule before it takes these very words, so it would never be asked. */
export type Standing = 'rules' | 'patterns' | { readonly answered: string };

/**
 * Finds that out by asking the tenant's packs the phrases themselves. Words the patterns already
 * take for an action are only given to somebody who means to take them over, which is named like
 * every other request that moves; for all other words the patterns keep whatever they find an
 * action for.
 */
export async function standingOf(deps: Pick<ControlPlaneDeps, 'registry'>, scope: TenantScope, current: Overlay | undefined, phrases: readonly string[]): Promise<ReadonlyMap<string, Standing>> {
  if (phrases.length === 0) return new Map();
  // Without what the wizard wrote earlier: a phrase is not in its own way.
  const registry = current?.routing ? deps.registry.over({ ...current, routing: current.routing.filter(({ after }) => after === undefined) }) : deps.registry;
  const places = await orNothing(placesOf(registry, scope, phrases));
  return new Map(places.map((place, index) => [phrases[index] as string, place.rule !== undefined ? { answered: nameOf(place) ?? place.rule } : place.action === undefined ? 'patterns' : 'rules']));
}

/** What cannot be served at all is refused elsewhere, with the reason. */
async function orNothing(places: Promise<readonly TextPlace[]>): Promise<readonly TextPlace[]> {
  try {
    return await places;
  } catch (error) {
    if (isPlatformError(error) && error.code === ErrorCodes.UNAVAILABLE) return [];
    throw error;
  }
}

const nameOf = ({ agent, subAgent, action }: TextPlace): string | null => action ?? (agent === undefined ? null : [agent, ...(subAgent === undefined ? [] : [subAgent])].join('/'));

/** Asks the plain requests of the tenant's packs once over its overlays as they are, and once with `wanted` in the place of the one for its pack. `said`: phrases to be asked as well; only those that go somewhere now, to an action or to an agent that would ask, can move. */
export async function movesOf(deps: Pick<ControlPlaneDeps, 'packs' | 'registry'>, scope: TenantScope, wanted: Overlay, said: readonly string[] = []): Promise<readonly Move[]> {
  const shelf = createShelf(deps.packs);
  const requests = currentTenant().packIds.flatMap((reference) => ((pack) => (pack ? requestsOf(pack) : []))(shelf.find(reference)));
  const texts = [...new Set([...requests, ...said])];
  if (texts.length === 0) return [];
  const [now, next] = [await orNothing(placesOf(deps.registry, scope, texts)), await orNothing(placesOf(deps.registry.over(wanted), scope, texts))];
  if (now.length === 0 || next.length === 0) return [];
  return texts.flatMap((text, index): Move[] => {
    const [before, after] = [now[index] as TextPlace, next[index] as TextPlace];
    if (nameOf(before) === nameOf(after) || (nameOf(before) === null && !requests.includes(text))) return [];
    return [{ text, from: nameOf(before), to: nameOf(after), ...(after.rule === undefined ? {} : { rule: after.rule }) }];
  });
}
