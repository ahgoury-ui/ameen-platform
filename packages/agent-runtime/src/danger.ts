/**
 * Danger to people or to what is theirs, and its loss, by words that are nobody's name for a thing
 * of a trade. A word of danger that is denied ("not urgent at all") or only asked about ("what does
 * the word urgent mean") is none. Only plain forms of both are known: in any doubt it is danger, and
 * a person is told. Decision 0127.
 */

/** As `foldText` writes them. */
export const PERIL = 'emergency|urgent|fire|smoke alarm|drown(?:ing|ed)?|hurt|injured|bleeding|unconscious|breathing|ambulance|police|weapon|gun|knife|attack(?:ed)?|threat(?:en(?:ed|ing)?)?|stolen|stole|theft|robbed|fraud|scam|scammed|hacked|unauthori[sz]ed|collapsed|died|dead|dying|'
  + 'النجده|الحقوني|حريق|حريقه|يغرق|غرق|اسعاف|شرطه|سلاح|مصاب|ينزف|يتنفس|طواري|سرق|سرقه|سرقت|سرقوا|مسروق(?:ه)?|انسرق|انسرقت|احتيال|نصب';
const WORDS = `${PERIL}|urgently|lost|عاجل|عاجله|ضاع|ضاعت|ضيعت|ضاعوا`;
const DANGER = new RegExp(`(?<![\\p{L}\\p{N}])(?:${WORDS})(?![\\p{L}\\p{N}])`, 'u');

/** Where a clause is over, or goes on with something else. */
const OVER = '(?=\\s*(?:$|[.,;:!?،؛؟\\n-]|(?:and|but|so|just|i|my|where|when|what|how|can|could|please|anyway|though|ابدا|لكن|لكني|بس|فقط|اين|وين|متي|كم|كيف|اريد|ابي|ابغي|عندي|لدي|و\\p{L}+)(?![\\p{L}])))';
/** What is said to be so or not so. That nobody breathes, that no police came, are no denials of danger; such words are left out. */
const STATES = 'urgent|urgently|an emergency|emergency|hurt|injured|lost|stolen|hacked|on fire|a fraud|fraud|a scam|a theft|a fire';
const THINGS = 'emergency|fire|fraud|theft|scam';
/** Of whom or what it is said: a clause that begins with the no, or with these before it. */
const SUBJECT = "(?:^|(?<=[.,;:!?\\n-]\\s*)|(?<![\\p{L}\\p{N}])(?:and|but|so)\\s+)";
const IT = "(?:(?:it|this|that|there|(?:my|the|our|his|her) \\p{L}+)(?:'s| is| was| has been)|i'm|i am|i was|we are|we're|they are|they're|he is|he's|she is|she's)";
const MILD = '(?:(?:really|definitely|certainly|at all|that|so|very|too|particularly|super)\\s+)*';
const DENIED: readonly RegExp[] = [
  new RegExp(`${SUBJECT}(?:(?:well|ok|okay|hi|hello|no),?\\s+)?(?:${IT}\\s+)?${MILD}not\\s+${MILD}(?:${STATES})(?:\\s+at all)?${OVER}`, 'gu'),
  new RegExp(`(?<![\\p{L}])(?:it|this|that|there|(?:my|the|our|his|her) \\p{L}+) (?:isn't|wasn't)\\s+${MILD}(?:any\\s+)?(?:${STATES})(?:\\s+at all)?${OVER}`, 'gu'),
  new RegExp(`(?<![\\p{L}])(?:it|this|that|there|(?:my|the|our|his|her) \\p{L}+)(?:'s| is| was)\\s+${MILD}not\\s+${MILD}(?:any\\s+)?(?:${STATES})(?:\\s+at all)?${OVER}`, 'gu'),
  new RegExp(`(?:(?<![\\p{L}])there(?:'s| is| was)|^)\\s*no (?:${THINGS})(?:\\s+(?:at all|here))?${OVER}`, 'gu'),
  new RegExp(`(?:^|(?<=[.,;:!?\\n-]\\s*)|(?<![\\p{L}])(?:it|this|that)(?:'s| is)\\s+)nothing (?:urgent)(?:\\s+at all)?${OVER}`, 'gu'),
  new RegExp(`(?<![\\p{L}])(?:و|ف)?(?:ليس|ليست|مش|مو|مب|غير)\\s+(?:(?:الامر|الموضوع|حاله|امر|شي)\\s+)?(?:عاجل|عاجله|طواري)(?:\\s+ابدا)?${OVER}`, 'gu'),
  new RegExp(`(?<![\\p{L}])(?:لا يوجد|ما في|مافي)\\s+(?:اي\\s+)?(?:حريق|طواري|احتيال)${OVER}`, 'gu'),
];
/** With one of these somebody else says it, or it is asked why nobody takes it for danger. */
const DOUBT = /(?<![\p{L}])(?:why|how is|how can|how come|since when|who|says?|said|saying|told|tells?|thinks?|thought|claims?|claimed|if|unless|until|yet|anymore|any more|no longer|(?:is|was|isn't|wasn't) (?:it|this|that|there)|لماذا|ليش|ليه|كيف ليس|قال|قالت|قالوا|يقول|يقولون|اذا|لو)(?![\p{L}])/u;

const QUOTED = `["'«“‘]?(?:${WORDS})["'»”’]?`;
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
