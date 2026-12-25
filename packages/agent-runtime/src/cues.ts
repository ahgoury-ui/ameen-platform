/**
 * Words of a language that show a message is not a request to do something: it says not to, it
 * asks about something, it tells what happened, or it asks to be shown. This is language data,
 * the same for every industry. Routing uses it for one thing: such a message is never placed at
 * an action that changes something.
 */

export type Cue = 'negated' | 'question' | 'past' | 'view';

const START = String.raw`^(?:(?:and|so|but|well|ok|okay|please|hi|hello|hey|sorry|excuse me)[,!. ]+)*`;
const EN: readonly (readonly [Cue, RegExp])[] = [
  ['negated', new RegExp(`${START}(?:do not|don'?t|never|no need to|you (?:should|must|need) not|no more)\\b`, 'iu')],
  ['negated', /\bi (?:never|did not|didn'?t) (?:ask|want|request|order)(?:ed)?\b|\bi (?:do not|don'?t) (?:want|need) (?:you |it |that |this |any |a |an |the )?/iu],
  ['negated', /^no\s+(?![,.!])\S.*\bplease[.! ]*$/iu],
  ['question', new RegExp(`${START}(?:what|why|when|where|who|whom|whose|which|how)\\b`, 'iu')],
  ['question', new RegExp(`${START}(?:did|does|do|is|are|was|were|has|have|had|am)\\s+(?:i|it|my|the|you|your|there|this|that|these|those|we|they|he|she|a|an|any|anyone|anybody|somebody|someone)\\b`, 'iu')],
  ['question', /\bwhat happens\b|,\s*(?:why|who did|how come)[?.! ]*$/iu],
  ['past', /\b(?:did not|didn'?t|was|were|wasn'?t|weren'?t|has not|hasn'?t|have not|haven'?t|had not|hadn'?t|yesterday|last (?:night|week|month|time)|never (?:came|arrived|showed|got|received))\b/iu],
  ['view', new RegExp(`${START}(?:show|list|display|view|see|tell me|let me see|give me a list)\\b`, 'iu')],
];
const AR: readonly (readonly [Cue, RegExp])[] = [
  ['negated', /^(?:من فضلك[،, ]+)?(?:لا|لن|لم|ما|بدون|دون)\s+(?![،,.!])/u],
  ['negated', /(?<![\p{L}])(?:لا أريد|لا اريد|لم أطلب|لم اطلب|لا تقم|لا ترسل)(?![\p{L}])/u],
  ['question', /^(?:ماذا|ما هو|ما هي|ما|لماذا|متى|أين|اين|كيف|هل|كم|من|أي|اي)(?![\p{L}])/u],
  ['past', /(?<![\p{L}])(?:لم|أمس|امس|البارحة|كان|كانت)(?![\p{L}])/u],
  ['view', /^(?:اعرض|أعرض|أرني|ارني|أظهر|اظهر|اذكر|أخبرني|اخبرني)(?![\p{L}])/u],
];

/** What a message shows itself to be, when it shows it: the first cue that fits. */
export function cueOf(text: string): Cue | undefined {
  const said = text.normalize('NFKC').trim();
  if (said === '') return undefined;
  return [...EN, ...AR].find(([, pattern]) => pattern.test(said))?.[0];
}

const NEGATIONS: readonly RegExp[] = [...EN, ...AR].filter(([cue]) => cue === 'negated').map(([, pattern]) => pattern);
/** How many words after its own a negation governs: "do not freeze", "don't ever send", "do not add an order note". */
const REACH_WORDS = 4;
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
  for (const clause of text.matchAll(/[^,;.!?،؛\n]+/gu)) {
    const lead = clause[0].length - clause[0].trimStart().length;
    const said = clause[0].trim();
    for (const pattern of NEGATIONS) {
      const match = pattern.exec(said);
      if (!match) continue;
      // "No towels please" is one whole clause: there the negation is its first word.
      const own = match[0].length === said.length ? (/^\S+\s*/.exec(said)?.[0].length ?? 0) : match.index + match[0].length;
      const reach = REACH.exec(said.slice(own))?.[0].length ?? 0;
      const from = clause.index + lead + own;
      found.push({ from, to: from + reach });
    }
  }
  return found;
}

/** Whether a message asks something: such a message is no value for a request that waits for one. */
export function asksSomething(text: string): boolean {
  return cueOf(text) === 'question' || /[?؟]\s*$/u.test(text.trim());
}
