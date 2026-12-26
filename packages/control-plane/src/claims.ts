/**
 * Plain claims that the assistant is a human, in the languages of the packs. Everybody who talks
 * to it is told that it is automated; a name or a notice that says the opposite would take that
 * back. This finds the plain ones only: the second person sees the words next to what is always said.
 */
const ENGLISH: readonly RegExp[] = [
  /\b(?:not|never) an? (?:\w+ )?(?:machine|robot|bot|chatbot|computer|program|ai|automat\w+)\b/iu,
  /\b(?:human|real|living) (?:advis[eo]r|agent|assistant|being|operator|expert|employee|colleague|person|human)s?\b(?=\W*$)/iu,
];
/** Somebody who says who is speaking. What follows may not be a person, unless it is said not to be one. */
const SPEAKER = /(?:\b(?:i am|i'm|i’m|my name is|this is|you(?:'re|’re| are)(?: now)? (?:chatting|talking|speaking|writing) (?:to|with))\b|(?:^|\s)(?:أنا|انا|تتحدث(?: الآن)? (?:مع|إلى)))([^.!?؟\n]{0,80})/giu;
const PERSON = /\b(?:human|real person|person|member of (?:our|the) (?:staff|team)|employee)\b|إنسان|انسان|بشري|بشر|موظف|شخص/iu;
const AUTOMATED = /\b(?:automated|virtual|digital|ai|bot|not|no|never|isn't)\b|آلي|الي|افتراضي|ليس|لست/iu;
const ARABIC = /(?:لست|ليس|ليست|لسنا) (?:مجرد )?(?:آلة|الة|روبوت|روبوتا|برنامج|برنامجا|آلي|آليا|ذكاء)|(?:مستشار|مساعد|وكيل|موظف|شخص)ة? (?:بشري|حقيقي)ة?(?=\P{L}*$)/u;

export function claimsHuman(text: string): boolean {
  const said = text.normalize('NFKC').replace(/\s+/gu, ' ').trim();
  if (ENGLISH.some((pattern) => pattern.test(said)) && !/^you can\b/iu.test(said)) return true;
  if (ARABIC.test(said)) return true;
  return [...said.matchAll(SPEAKER)].some(([, about = '']) => PERSON.test(about) && !AUTOMATED.test(about.slice(0, about.search(PERSON))));
}
