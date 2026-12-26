/**
 * What a question asks for, taken apart. Each part has to be in a passage before the passage may
 * answer: the thing asked about by every word that tells it apart ("platinum card" is not "card"),
 * and what is asked of it, by the kind of thing a text tells ("how much" wants a price). Words
 * that only carry a question may be missing. Decision 0078.
 */
import { ABROAD_WORDS, HERE, HERE_WORDS, CLOCK, MONEY, SPAN, WEEKDAY, WEEKDAYS, WHEN, ABROAD, AGE } from './marks.js';
import { phraseAt, type Same } from './same.js';
import { forWhom, peopleIn } from './whom.js';
import { foldText, foldedWords, isEmptyWord, joined, stem } from './words.js';

export interface Part {
  /** Any one of these, each whole. */
  readonly stands: readonly (readonly string[])[];
  /** A passage without it does not answer. */
  readonly needed: boolean;
  /** Says what the question is about, and not only what is asked of it. */
  readonly names: boolean;
}

const word = (inside: string): RegExp => new RegExp(`(?<![\\p{L}\\p{N}])(?:${inside})(?![\\p{L}\\p{N}])`, 'gu');
/** What is asked of a thing, with the words that say so. The first that fits takes them. */
const ASKED: readonly (readonly [RegExp, string | undefined])[] = [
  [word('\\d{1,3}[\\s-]years?[\\s-]olds?|(?:five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen)[\\s-]years?[\\s-]olds?'), AGE],
  [word('how (?:old|young)|(?:what|which|until what|from what|at what) age|كم (?:عمر|سن)'), AGE],
  [word('how (?:long|soon|quickly|fast|often|frequently)|how many (?:minutes|hours|days|weeks|months|years|nights|times)(?! can)|كم (?:مده|من الوقت|وقت|يوما?|ساعه|دقيقه|شهرا?|سنه|اسبوعا?|مره)|(?:ال)?كم دقيقه'), SPAN],
  [word('what time|at what time|(?<=^\\s*(?:(?:hi|hello|hey|please|and|so|until|till|from|since|by)\\s+)*|(?:until|till|since|know|me|and|or|[?.!,;])\\s*)when|(?:on )?(?:what|which) (?:days?|weekdays?|times?|hours|dates?)|(?:اي|في اي|ب?اي) (?:وقت|ساعه|يوم|ايام)|(?:ال)?متي|ايمتي|امتي|امتا|وقتاش'), WHEN],
  [word('how much(?= (?:is|are|does|do|did|for|to|would|will|it|the|a|an)(?![\\p{L}]))|how much(?=\\s*(?:[?؟]|$))|و?بكم|و?بقديش|بكام'), MONEY],
  [word(ABROAD_WORDS), ABROAD],
  [word(HERE_WORDS), HERE],
  [word('how (?:big|large|far|late|early|many|much)|(?:can|may|could|must|should|do) (?:i|we) (?:have to |need to )?bring|(?:what|which) (?:documents?|papers|paperwork)|good (?:morning|evening|afternoon)|و?كم|قديش|قداش|كام'), undefined],
];
/** The first question of an hour is about when, whatever starts or ends then. */
const EVENTS = new Set(('open opens opened close closes closed closing shut start starts begin begins end ends finish finishes serve served serves run runs arrive arrives leave leaves go goes come comes stop stops '
  + 'يخلص تخلص يغلق تغلق يقفل تقفل يسكر تسكر يبدا تبدا ينتهي تنتهي يقدم تقدم').split(' ').map(foldText));
const WEEKDAY_WORD = new RegExp(`^(?:${WEEKDAYS})$`, 'u');

/** Asks for an hour without a question: "closing time". */
const HOURS = new Set('time times hour hours دوام مواعيد موعد اوقات ساعات'.split(' ').map(foldText));
const PART_OF_DAY = new Set('morning mornings evening evenings afternoon afternoons night nights tonight صباحا الصباح مساء المساء ليلا الليل midnight midday noon'.split(' ').map(foldText));

/** Words that carry a question and say nothing about the thing it is about. */
const LIGHT = new Set(('hello hi hey thanks thank good dear sir madam ok okay well oh kindly '
  + 'take takes taken taking go goes going come comes coming make makes making put see find found look looking use using happen happens work works run runs running stay arrive arrives become becomes offer offers provide provides exist exists mean means know wonder wondering ask asking question question hear say says said call called learn understand explain describe compare compared inform information info details detail '
  + 'possible able available available actually exactly really maybe perhaps currently now today tomorrow still already yet ever never always usually normally generally often sometimes soon again back instead otherwise together apart besides example '
  + 'thing things something anything everything nothing someone somebody anyone anybody everyone everybody people person place way ways kind type sort case bit lot lots number amount total overall time times day days week weeks month months year years hour hours minute minutes date '
  + 'year old aged long short far near around within during across along through between until till while since because however though although unless except without '
  + 'next last one two three four five six seven eight nine ten both either neither per inside own else another certain different various several few less least enough quite rather '
  + 'yes sure right correct true think believe suppose hope wish love like prefer try trying start visit visitor visitors customer customers guest guests item items product products device devices shop store branch today\'s '
  + 'got having done doing getting gets gotten gives given giving wanted wanting needed wants tells telling told shows showing must allowed allow permitted '
  + 'اهلا مرحبا السلام عليكم شكرا صباح الخير ايه ليه فين وين شنو شلون كيفك ممكن اعرف نعرف معلومات معلومه عندي حاب حابب محتاج احتاج لازم مطلوب المطلوب ضروري يجب علي عليك الان حاليا اليوم الحين هلا دلوقتي بكره غدا '
  + 'ياخذ تاخذ يستغرق تستغرق ياخد تاخد يحتاج تحتاج يحصل تحصل احصل نحصل اخذ اجيب اجي اروح يصير تصير يتم تتم توفرون توفر يتوفر متوفر متوفره متاح متاحه تقدمون تقدم يقدم نقدم موجود موجوده شيء شي حاجه احد شخص ناس جهاز منتج مكان طريقه نوع يوم ايام ساعه ساعات وقت مره مرات سنه شهر اسبوع دقيقه '
  + 'اول ثاني واحد واحده اثنين ثلاثه اخر اخري فقط ايضا كمان برضو مثلا يعني طيب معي معاي عشان علشان لاجل اللي الي مو مش ما شو قديش بالضبط تقريبا خلال داخل حول حسب بخصوص سؤال استفسار اسال افعل اعمل نعمل').split(' ').map(foldText));
/** In Arabic with its article too: `الجهاز` says no more than `جهاز`. */
const isLight = (folded: string): boolean => LIGHT.has(folded) || LIGHT.has(folded.replace(/^(?:[وب]?ال|لل)/u, ''));
/** What a figure counts. Then it is a quantity the answer may put otherwise: 20 years is not under 18. */
const COUNTED = new Set('aed usd eur gbp sar qar kwd bhd omr jod egp dirham dirhams riyal riyals dinar dinars dollar dollars euro euros pound pounds percent year years month months week weeks day days night nights hour hours minute minutes kilogram kilograms kilo kilos kg gram grams g lb lbs km kilometre kilometres kilometer kilometers metre metres meter meters m cm mm litre litres liter liters am pm people persons درهم درهما دراهم ريال ريالا دينار دولار يورو بالميه سنه سنوات شهر اشهر اسبوع اسابيع يوم ايام ليله ليال ساعه ساعات دقيقه دقايق كيلو كيلوجرام كجم كغ جرام متر كم اشخاص'.split(' ').map(foldText));

const CURRENCY = new Set('aed usd eur gbp sar dirham dirhams riyal riyals dinar dinars dollar dollars euro euros درهم دراهم ريال دينار دولار'.split(' ').map(foldText));

interface Token {
  readonly word: string;
  readonly term: string;
  readonly quantity: boolean;
  /** Its place among all words of the question, and the word before it. */
  readonly at: number;
  readonly after: string | undefined;
}

const NUMBERED = new Set(['number', 'no', 'nr', 'رقم']);
const figure = (word: string | undefined): boolean => word !== undefined && /^\d/.test(word);

function tokensOf(text: string): Token[] {
  const all = foldedWords(text);
  return all.flatMap((one, at) => {
    if (isEmptyWord(one)) return [];
    const beside = [all[at - 1], all[at + 1]];
    const quantity = figure(one) ? one.includes(':') || beside.some((other) => COUNTED.has(other ?? '')) : COUNTED.has(one) && beside.some(figure);
    return [{ word: one, term: stem(one), quantity, at, after: all[at - 1] }];
  });
}

const light = (stands: Part['stands']): Part => ({ stands, needed: false, names: false });
const onlyMarks = (stands: Part['stands']): boolean => stands.some(([first]) => first !== undefined && first.startsWith('#') && first !== ABROAD && first !== HERE);

/** A figure that counts nothing is the name of something, as in "plan 20": then it belongs to the word beside it. */
function figurePart(tokens: readonly Token[], at: number, before: Part | undefined): Part {
  const { term, quantity } = tokens[at] as Token;
  if (quantity) return light([[term]]);
  const name = tokens[at - 1] && NUMBERED.has((tokens[at - 1] as Token).word) ? [tokens[at - 1], tokens[at - 2]] : [tokens[at - 1], tokens[at + 1]];
  const beside = name.filter((one): one is Token => one !== undefined && !figure(one.word) && (!isLight(one.word) || NUMBERED.has(one.word)));
  if (beside.length === 0) return { stands: [[term]], needed: true, names: true };
  // Under another name of the same thing it has the same number.
  const others = before?.names ? before.stands.map((terms) => terms.at(-1) as string).filter((one) => !one.startsWith('#')) : [];
  return { stands: [...new Set([...beside.map((one) => one.term), ...others])].map((one) => [joined(one, term)]), needed: true, names: true };
}

/** One word of the question. `near`: the word of the documents it is a misspelling of. */
function wordPart({ word: written, term }: Token, when: boolean, near: (term: string, word: string) => string | undefined): Part {
  if (WEEKDAY_WORD.test(written)) return { stands: [[term], [WEEKDAY]], needed: true, names: true };
  if (PART_OF_DAY.has(written)) return { stands: [[term], [CLOCK]], needed: true, names: false };
  if (CURRENCY.has(written)) return { stands: [[term], [MONEY]], needed: true, names: false };
  if (isLight(written)) return light([[term]]);
  if (when && EVENTS.has(written)) return { stands: [[term], [WHEN]], needed: true, names: false };
  const meant = near(term, written);
  return { stands: meant === undefined ? [[term]] : [[term], [meant]], needed: true, names: true };
}

/**
 * How much of a question is read. Nobody asks for more things at once than a paragraph can hold,
 * and one that does is answered by none.
 */
export const MOST_PARTS = 24;
const MOST_TOKENS = 400;
const NOTHING: readonly Part[] = [];

/** The parts of a question, each once: a word said twice asks for no more. */
class Parts {
  readonly list: Part[] = [];
  readonly #known = new Map<string, number>();

  add(part: Part): void {
    const key = part.stands.map((terms) => terms.join(' ')).sort().join('|');
    const at = this.#known.get(key);
    if (at === undefined) this.#known.set(key, this.list.push(part) - 1);
    else if (part.needed && !(this.list[at] as Part).needed) this.list[at] = part;
  }

  /** Whether it asks for more than is read. Words that only carry the question are left out instead. */
  get tooMany(): boolean {
    return this.list.filter(({ needed }) => needed).length > MOST_PARTS;
  }

  done(): readonly Part[] {
    return [...this.list.filter(({ needed }) => needed), ...this.list.filter(({ needed }) => !needed)].slice(0, MOST_PARTS);
  }
}

/** What a word for people is said of: what follows it ("children's pool"), what it is for ("a pool for children"), and in Arabic what stands before it. */
function besidePeople(tokens: readonly Token[], index: number): { readonly at: number; readonly near: 'beside' | 'with' } | undefined {
  const { word: written, at, after } = tokens[index] as Token;
  if (/\p{Script=Arabic}/u.test(written)) return { at: index - 1, near: written.startsWith('لل') ? 'with' : 'beside' };
  if (after === 'for') return { at: index - 1, near: 'with' };
  const next = tokens[index + 1];
  return next && (next.at === at + 1 || (next.at === at + 2 && next.after === 's')) ? { at: index + 1, near: 'beside' } : undefined;
}

/** That a thing is somebody's, as a part of its own. */
function whomPart(kind: string, thing: Part, own: string, near: 'beside' | 'with'): Part | undefined {
  const stands = thing.stands.flatMap((way) => (way.length === 1 ? [[forWhom(near, kind, way[0] as string)]] : []));
  if (stands.length === 0) return undefined;
  return { stands: near === 'beside' ? [...stands, [forWhom('before', kind, own)]] : stands, needed: true, names: false };
}

export function askedIn(text: string, same: Same, near: (term: string, word: string) => string | undefined): readonly Part[] {
  let rest = ` ${foldText(text).slice(0, 2000).replace(/\s+/gu, ' ')} `;
  const asked = new Set<string>();
  for (const [pattern, mark] of ASKED) {
    rest = rest.replace(pattern, () => {
      if (mark !== undefined) asked.add(mark);
      return ' ';
    });
  }
  const parts = new Parts();
  for (const mark of asked) parts.add({ stands: [[mark]], needed: true, names: mark === ABROAD || mark === HERE });
  const tokens = tokensOf(rest);
  if (tokens.length > MOST_TOKENS) return NOTHING;
  const terms = tokens.map(({ term }) => term);
  let before: Part | undefined;
  const byToken = new Map<number, Part>();
  const add = (part: Part, at: number): void => {
    parts.add((before = part));
    byToken.set(at, part);
  };
  const when = asked.has(WHEN) || asked.has(SPAN) || tokens.some(({ word: one }) => HOURS.has(one));
  for (let at = 0; at < tokens.length && !parts.tooMany; at += 1) {
    const token = tokens[at] as Token;
    if (figure(token.word)) {
      add(figurePart(tokens, at, before), at);
      continue;
    }
    if (token.quantity) {
      add(light([[token.term]]), at);
      continue;
    }
    const plain = wordPart(token, when, near);
    const meant = plain.stands.at(-1)?.[0] ?? token.term;
    const group = phraseAt(same, terms, at) ?? (meant === token.term || meant.startsWith('#') ? undefined : phraseAt(same, terms.with(at, meant), at));
    // A light word starts a phrase, and is no group by itself.
    if (!group || (!plain.needed && group.length === 1) || (when && !plain.names && plain.needed)) {
      add(plain, at);
      continue;
    }
    add({ stands: [...group.stands, ...plain.stands], needed: true, names: !onlyMarks(group.stands) }, at);
    at += group.length - 1;
  }
  if (parts.tooMany) return NOTHING;
  for (const [index, { word: written }] of tokens.entries()) {
    const [kind, beside] = [peopleIn(written), besidePeople(tokens, index)];
    const thing = beside && byToken.get(beside.at);
    // Where both are one phrase, such as a children's account, there is no part of its own for the thing.
    if (!beside || kind === undefined || !byToken.has(index) || !thing?.needed) continue;
    const whom = whomPart(kind, thing, (tokens[beside.at] as Token).term, beside.near);
    if (whom) parts.add(whom);
  }
  if (parts.tooMany) return NOTHING;
  const list = parts.done();
  // Where nothing else is named, a quantity is: "3 hours".
  if (!list.some(({ names }) => names)) return list.map((part) => (part.stands.some(([first]) => /^\d/.test(first ?? '')) ? { ...part, needed: true, names: true } : part));
  return list;
}
