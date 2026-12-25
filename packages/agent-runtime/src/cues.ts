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

/** Whether a message asks something: such a message is no value for a request that waits for one. */
export function asksSomething(text: string): boolean {
  return cueOf(text) === 'question' || /[?؟]\s*$/u.test(text.trim());
}
