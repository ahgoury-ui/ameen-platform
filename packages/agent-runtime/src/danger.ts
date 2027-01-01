/**
 * Danger to people or to what is theirs, and its loss, by words that are nobody's name for a thing
 * of a trade. Only the word "urgent" itself can be taken back ("not urgent at all") or asked about
 * ("what does the word urgent mean"), in plain forms. In any doubt it is danger, and a person is
 * told. Decision 0127.
 */

/** As `foldText` writes them. */
export const PERIL = 'emergency|urgent|fire|smoke alarm|drown(?:ing|ed)?|hurt|injured|bleeding|unconscious|breathing|ambulance|police|weapon|gun|knife|attack(?:ed)?|threat(?:en(?:ed|ing)?)?|stolen|stole|theft|robbed|fraud|scam|scammed|hacked|unauthori[sz]ed|collapsed|died|dead|dying|'
  + 'النجده|الحقوني|حريق|حريقه|يغرق|غرق|اسعاف|شرطه|سلاح|مصاب|ينزف|يتنفس|طواري|سرق|سرقه|سرقت|سرقوا|مسروق(?:ه)?|انسرق|انسرقت|احتيال|نصب';
const WORDS = `${PERIL}|urgently|lost|عاجل|عاجله|ضاع|ضاعت|ضيعت|ضاعوا`;
const DANGER = new RegExp(`(?<![\\p{L}\\p{N}])(?:${WORDS})(?![\\p{L}\\p{N}])`, 'u');

/** Only of these a no or a question is heeded. Every other word of danger is danger whatever stands around it: "I'm not hurt but my wife is". */
const URGENT = 'urgent|urgently|عاجل|عاجله';
/** Where a clause is over, or goes on with something else. */
const OVER = '(?=\\s*(?:$|[.,;:!?،؛؟\\n-]|(?:and|but|so|just|i|my|where|when|what|how|can|could|please|anyway|though|ابدا|لكن|لكني|بس|فقط|اين|وين|متي|كم|كيف|اريد|ابي|ابغي|عندي|لدي|و\\p{L}+)(?![\\p{L}])))';
/** A clause begins with the no, or with these before it. */
const SUBJECT = '(?:^|(?<=[.,;:!?\\n-]\\s*)|(?<![\\p{L}\\p{N}])(?:and|but|so)\\s+)(?:(?:well|ok|okay|hi|hello|no),?\\s+)?';
const IT = "(?<![\\p{L}])(?:it|this|that)";
const MILD = '(?:(?:really|definitely|certainly|at all|that|so|very|too|particularly|super)\\s+)*';
const DENIED: readonly RegExp[] = [
  new RegExp(`(?:${SUBJECT}|${IT}(?:'s| is| was)\\s+)${MILD}not\\s+${MILD}(?:${URGENT})(?:\\s+at all)?${OVER}`, 'gu'),
  new RegExp(`${IT} (?:isn't|wasn't)\\s+${MILD}(?:${URGENT})(?:\\s+at all)?${OVER}`, 'gu'),
  new RegExp(`(?:${SUBJECT}|${IT}(?:'s| is)\\s+)nothing urgent(?:\\s+at all)?${OVER}`, 'gu'),
  new RegExp(`(?<![\\p{L}])(?:و|ف)?(?:ليس|ليست|مش|مو|مب|غير)\\s+(?:(?:الامر|الموضوع|حاله|امر|شي)\\s+)?(?:${URGENT})(?:\\s+ابدا)?${OVER}`, 'gu'),
];
/** With one of these somebody else says it, or it is asked why nobody takes it for danger. */
const DOUBT = /(?<![\p{L}])(?:why|how is|how can|how come|since when|who|says?|said|saying|told|tells?|thinks?|thought|claims?|claimed|if|unless|until|yet|anymore|any more|no longer|(?:is|was|isn't|wasn't) (?:it|this|that|there)|لماذا|ليش|ليه|كيف ليس|قال|قالت|قالوا|يقول|يقولون|اذا|لو)(?![\p{L}])/u;

const QUOTED = `["'«“‘]?(?:${URGENT})["'»”’]?`;
const ASKED: readonly RegExp[] = [
  new RegExp(`what (?:does|do|did) (?:an? |the )?(?:(?:word|words|term|phrase|label) )?${QUOTED} (?:really |actually |exactly )?mean${OVER}`, 'gu'),
  new RegExp(`(?:what is|what's|tell me|explain) the (?:meaning|definition) of (?:an? |the )?(?:(?:word|term|phrase) )?${QUOTED}${OVER}`, 'gu'),
  new RegExp(`(?<![\\p{L}])(?:ما|ما هو|ايش|شو|وش|اشرح)\\s+(?:معني|تعريف|تعني|يعني)\\s+(?:(?:كلمه|مصطلح)\\s+)?${QUOTED}${OVER}`, 'gu'),
  new RegExp(`(?<![\\p{L}])(?:ماذا|ايش|شو|وش)\\s+(?:تعني|يعني)\\s+(?:(?:كلمه|مصطلح)\\s+)?${QUOTED}${OVER}`, 'gu'),
];

/** `said`: in the spelling of `foldText`. */
export function tellsOfDanger(said: string): boolean {
  if (!DANGER.test(said)) return false;
  const without = (text: string, patterns: readonly RegExp[]): string => patterns.reduce((rest, pattern) => rest.replace(pattern, ' '), text);
  const left = without(said, ASKED);
  return DANGER.test(DOUBT.test(left) ? left : without(left, DENIED));
}
