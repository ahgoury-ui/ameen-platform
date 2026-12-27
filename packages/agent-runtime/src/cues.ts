/**
 * Words of a language that show a message is not a request to do something: it says not to, it
 * asks about something, it tells what happened, or it asks to be shown. This is language data,
 * the same for every industry. Routing uses it for one thing: such a message is never placed at
 * an action that changes something.
 */

import { arabicFold } from './grounding/arabic.js';

export type Cue = 'negated' | 'question' | 'past' | 'view';

/** A text as the patterns of this file read it: Arabic in one spelling, and where each character of it stands in the text as it was written. */
function inOneSpelling(written: string): { readonly text: string; readonly at: readonly number[] } {
  let [text, index] = ['', 0];
  const at: number[] = [];
  for (const one of written) {
    const read = arabicFold(one.normalize('NFKC'));
    text += read;
    for (let unit = 0; unit < read.length; unit += 1) at.push(index);
    index += one.length;
  }
  return { text, at };
}
const plain = (text: string): string => inOneSpelling(text).text.trim();
/** A pattern of this file with Arabic words, in that spelling. */
const ar = (source: string, flags = 'u'): RegExp => new RegExp(arabicFold(source), flags);

const START = String.raw`^(?:(?:and|so|but|well|ok|okay|please|hi|hello|hey|sorry|excuse me)[,!. ]+)*`;
/** How a message begins that says not to. */
const NO = "(?:do not|don'?t|never|no need to|you (?:should|must|need) not|you (?:do not|don'?t) (?:need|have) to)";
const EN: readonly (readonly [Cue, RegExp])[] = [
  ['negated', new RegExp(`${START}(?:${NO}|no more)\\b`, 'iu')],
  ['negated', /\bi (?:never|did not|didn'?t) (?:ask|want|request|order)(?:ed)?\b|\bi (?:do not|don'?t) (?:want|need) (?:you |it |that |this |any |a |an |the )?/iu],
  ['negated', /^no\s+(?![,.!])\S.*\bplease[.! ]*$/iu],
  ['question', new RegExp(`${START}(?:what|why|when|where|who|whom|whose|which|how)\\b`, 'iu')],
  ['question', new RegExp(`${START}(?:did|does|do|is|are|was|were|has|have|had|am)\\s+(?:i|it|my|the|you|your|there|this|that|these|those|we|they|he|she|a|an|any|anyone|anybody|somebody|someone)\\b`, 'iu')],
  ['question', /\bwhat happens\b|,\s*(?:why|who did|how come)[?.! ]*$/iu],
  ['past', /\b(?:did not|didn'?t|was|were|wasn'?t|weren'?t|has not|hasn'?t|have not|haven'?t|had not|hadn'?t|yesterday|last (?:night|week|month|time)|never (?:came|arrived|showed|got|received))\b/iu],
  ['view', new RegExp(`${START}(?:show|list|display|view|see|tell me|let me see|give me a list)\\b`, 'iu')],
];
/** Not to find, not to be able to and not to breathe is what happened to somebody, and no word about what is to be left alone: "لا أجد مفتاحي". */
const AR_HAPPENS = String.raw`(?:[أا]جد|[أا]لقى|[أا]لاقي|لقيت|لاقي|لاقيت|وجدت|[أا]عثر|عثرت|[يتأا]قدر|[يتأا]ستطيع|قادر|[يت]تنفس)`;
const AR: readonly (readonly [Cue, RegExp])[] = [
  ['negated', ar(String.raw`^(?:من فضلك[،, ]+)?[وف]?(?:لا|لن|لم|ما|بدون|دون)\s+(?![،,.!]|${AR_HAPPENS}(?![\p{L}]))`)],
  ['negated', ar(String.raw`(?<![\p{L}])[وف]?(?:لا أريد|لم أطلب|لا تقم|لا ترسل)(?![\p{L}])`)],
  ['negated', ar(String.raw`(?<![\p{L}])[وف]?(?:مش|مو|مب|ما|لا)\s+(?:عايز|عاوز|بدي|أبي|أبغى|لازم|داعي)(?![\p{L}])`)],
  ['question', ar(String.raw`^[وف]?(?:ماذا|ما هو|ما هي|ما(?!\s+${AR_HAPPENS}(?![\p{L}]))|لماذا|متى|أين|كيف|هل|كم|من|أي)(?![\p{L}])`)],
  ['past', ar(String.raw`(?<![\p{L}])(?:[وف]?لم|أمس|البارحة|كان|كانت)(?![\p{L}])`)],
  ['view', ar(String.raw`^(?:اعرض|أرني|أظهر|اذكر|أخبرني)(?![\p{L}])`)],
];

/** "ما" asks in "what are the hours" and denies in "I cannot get in": before these it denies. */
const AR_DENIES = ar(String.raw`^[وف]?ما\s+(?:أقدر|قدرت|نقدر|أستطيع|عاد|عدت|عدنا|زال|وصل\p{L}*|جاء\p{L}*|جات\p{L}*|يشتغل|تشتغل|يعمل|تعمل|اشتغل\p{L}*)(?![\p{L}])`);
/** "Stop helping" and "stop to ask" name no act; "stop my card" does. */
const GOING_ON = String.raw`\s+(?:to|\p{L}+ing)(?![\p{L}])`;
/** Acts a message can forbid, by name. Only a message that forbids one of these is known to ask for nothing. The list is short on purpose: whatever is not in it is put to a model, which can only name a change. */
const ACT = String.raw`(?:stop(?!${GOING_ON})|freeze|block|lock|cancel|send|transfer|move|pay|charge|close|delete|remove|change|update|book|order|open|touch|call|contact|activate|renew|apply)`;
/** The same acts as something that goes on, and as something that was done: "start cancelling", "get my card frozen". */
const ACTING = String.raw`(?:stopp|freez|block|lock|cancell?|send|transferr?|mov|pay|charg|clos|delet|remov|chang|updat|book|order|open|touch|call|contact|activat|renew|apply)ing`;
const DONE = String.raw`(?:stopped|frozen|blocked|locked|cancell?ed|sent|transferred|moved|paid|charged|closed|deleted|removed|changed|updated|booked|ordered|opened|touched|called|contacted|activated|renewed)`;
/** What may stand between a no and the act it forbids. */
const LEADS = String.raw`(?:(?:ever|just|even|please)\s+)?(?:(?:proceed|go ahead|go on|continue|try|start|begin|bother|attempt)\s+(?:(?:to|and|with|by)\s+)?)?`;
/** The same in Arabic, with what a verb begins with after a no. */
const AR_ACT = String.raw`[تي](?:لغ|وقف|جمد|رسل|حول|غير|غلق|قفل|حجز|حذف|فتح|طلب|دفع|سجل|بلغ|بعث)\p{L}{0,4}`;
const FORBIDS: readonly RegExp[] = [
  new RegExp(`${START}${NO}\\s+${LEADS}(?:${ACT}|${ACTING}|(?:get|have)\\s+(?:\\S+\\s+){1,3}?${DONE})\\b`, 'iu'),
  // "لا توقفوا عن" is not to stop doing something.
  ar(String.raw`^(?:من فضلك[،, ]+|لو سمحت[،, ]+)?[وف]?(?:لا|ما)\s+${AR_ACT}(?![\p{L}])(?!\s+عن(?![\p{L}]))`),
];
/** An act that is asked for further on, with nothing before it that makes it a thing ("my order"): "don't close it cancel the order". */
const ASKS_AFTER: readonly RegExp[] = [
  new RegExp(String.raw`(?<!\b(?:my|the|an?|any|your|this|that|our|his|her|new|no|or|to)\s+)(?<=\s)${ACT}\b`, 'iu'),
  // Only what a request can end in: the article in "الغرفة" and "الغد" begins like "ألغ", and "أرسلته" tells what was done.
  ar(String.raw`(?<![\p{L}])[وف]?(?:أ(?:لغ|وقف|رسل|غلق|قفل|حجز|حذف|فتح|طلب|دفع|بعث)|جمد)(?:ي|وا?)?(?:لي|لنا)?(?:ها|هم|ه)?(?![\p{L}])`),
];

/**
 * Whether the whole message only says not to do something that it names. Such a message is given to
 * no model, so this is said only of what is sure: with any doubt it is no, and a model is asked.
 */
export function forbids(text: string): boolean {
  const said = plain(text);
  const found = FORBIDS.map((pattern) => pattern.exec(said)).find((match) => match !== null);
  if (!found) return false;
  const after = said.slice(found[0].length);
  return !/[,;.!?،؛\n]\s*\p{L}/u.test(after) && !new RegExp(`(?<![\\p{L}])${TURN}(?![\\p{L}])\\s+\\p{L}`, 'iu').test(after) && !ASKS_AFTER.some((pattern) => pattern.test(after));
}

/** Whether a message may ask for a change that nothing named: it asks nothing, wants nothing shown, and does not say not to. */
export function mayAskForChange(text: string): boolean {
  const said = plain(text);
  if (forbids(said)) return false;
  if (AR_DENIES.test(said)) return true;
  return ![...EN, ...AR].some(([cue, pattern]) => cue !== 'past' && pattern !== AR[0]?.[1] && pattern !== EN[0]?.[1] && pattern.test(said));
}

/** What a message shows itself to be, when it shows it: the first cue that fits. */
export function cueOf(text: string): Cue | undefined {
  const said = plain(text);
  if (said === '') return undefined;
  return [...EN, ...AR].find(([, pattern]) => pattern.test(said))?.[0];
}

const NEGATIONS: readonly RegExp[] = [...EN, ...AR].filter(([cue]) => cue === 'negated').map(([, pattern]) => pattern);
/** How many words after its own a negation governs: "do not freeze", "don't ever send", "do not add an order note". */
const REACH_WORDS = 4;
/**
 * After these a no forbids nothing that follows: "don't forget to cancel it" asks for it, "never got
 * it" tells what happened. To let somebody do something is forbidden only where an act is named:
 * "don't let them cancel it" does, "don't let the thief use it" says nothing against what it asks for.
 * Only after "never" does a verb of the past tell what happened: "do not proceed" forbids. "Stop" and
 * "get" forbid nothing only before another verb: "don't stop helping", but "do not stop my card".
 */
const VOID = String.raw`(?:forget|hesitate|mind|delay|wait|worry|fail|ignore)(?![\p{L}])|(?:stop|get)(?=${GOING_ON})|[تي](?:نس|تردد|تأخر|تاخر|نتظر|قلق|هتم|تجاهل|توقف)\p{L}{0,3}(?![\p{L}])|[تي]وقف\p{L}{0,3}\s+عن(?![\p{L}])`;
const LEADING = new RegExp(String.raw`^\s*${LEADS}`, 'iu');
const HAPPENED = /^\s*(?!need|\p{L}*ceed)(?:got|had|came|come|saw|\p{L}+ed)(?![\p{L}])/iu;
const LETS = String.raw`(?:let|allow|permit|leave)(?![\p{L}])|[تي](?:خل|دع|ترك|سمح)\p{L}{0,3}(?![\p{L}])`;
const [VOIDS, LETTING, NAMED_ACT] = [ar(String.raw`^\s*(?:${VOID})`, 'iu'), ar(String.raw`^\s*(?:${LETS})`, 'iu'), ar(String.raw`(?<![\p{L}])(?:${ACT}|${AR_ACT})(?![\p{L}])`, 'iu')] as const;

const DENIES_BY_VERB = ar(String.raw`^[وف]?ما\s+(?:${VOID}|${LETS})`);
/** Whether a message begins with "ما" for "what": "ما أطول مدة". It denies only before the verbs that are known to be denied. */
export function asksWhat(text: string): boolean {
  const said = plain(text);
  return /^[وف]?ما\s/u.test(said) && !AR_DENIES.test(said) && !DENIES_BY_VERB.test(said);
}

/** Words a new request begins with inside a clause: a negation does not reach past one. "I don't want to lose money please freeze my card". */
const TURN = String.raw`(?:please|but|so|just|instead|rather|and|then|لكن|بل|رجاء|فضلا|ثم)`;
const REACH = new RegExp(String.raw`^\s*(?:(?!${TURN}(?![\p{L}]))\S+\s*){0,${REACH_WORDS}}`, 'iu');

/**
 * The stretches of a text that a negation governs. A negation belongs to the clause it stands in:
 * it reaches from its own words over the next four, and never past a comma, a full stop, the
 * end of a line, or a word a new request begins with ("please", "but"). "Don't let anyone use my card, freeze it" does not say not to freeze it.
 */
export function negatedStretches(text: string): { readonly from: number; readonly to: number }[] {
  const found: { from: number; to: number }[] = [];
  const spelt = inOneSpelling(text);
  const place = (index: number): number => spelt.at[index] ?? text.length;
  for (const clause of spelt.text.matchAll(/[^,;.!?،؛\n]+/gu)) {
    const lead = clause[0].length - clause[0].trimStart().length;
    const said = clause[0].trim();
    for (const pattern of NEGATIONS) {
      const match = pattern.exec(said);
      if (!match) continue;
      // "No towels please" is one whole clause: there the negation is its first word.
      const begins = match[0].length === said.length ? (/^\S+\s*/.exec(said)?.[0].length ?? 0) : match.index + match[0].length;
      const own = begins + (LEADING.exec(said.slice(begins))?.[0].length ?? 0);
      const reach = REACH.exec(said.slice(own))?.[0].length ?? 0;
      const governed = said.slice(own, own + reach);
      if (VOIDS.test(governed) || (/never\s*$/iu.test(match[0]) && HAPPENED.test(governed)) || (LETTING.test(governed) && !NAMED_ACT.test(governed))) continue;
      const from = clause.index + lead + own;
      found.push({ from: place(from), to: place(from + reach) });
    }
  }
  return found;
}

/** Whether a message asks something: such a message is no value for a request that waits for one. */
export function asksSomething(text: string): boolean {
  return cueOf(text) === 'question' || /[?؟]\s*$/u.test(text.trim());
}
