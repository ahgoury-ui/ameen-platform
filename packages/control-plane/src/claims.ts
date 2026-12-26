/**
 * Everybody who talks to the assistant is told that it is automated. No list of words can say
 * whether a name or a notice takes that back: "Ask for a human agent" is honest and "Live support"
 * may not be. So only a sentence in which the assistant itself says that it is a human is refused,
 * in the languages of the packs. Whatever else speaks of a person is pointed out to the two people
 * who answer for it, beside what is always said.
 */
/** Where a sentence or a part of one ends. What an adjective stands before is something else than a human: "a human resources desk". */
const END = '(?=\\s*(?:$|[.,;:!…،؛\\n"\'”»)]|(?:and|who|here|like you|just like|و))(?!-))';
const I_AM = /(?:^|[^\p{L}])(?:i am|i'm|i’m|im|we are|we're|we’re)\s+(?:(?:really|actually|indeed|truly|of course|just|only|also)\s+)?/u.source;
const CLAIMS: readonly RegExp[] = [
  new RegExp(`${I_AM}(?:(?:a|an|all)\\s+)?(?:(?:real|actual|live|living|true|genuine)\\s+)?(?:humans?(?: beings?)?|real (?:persons?|people)|actual persons?|flesh and blood)${END}`, 'iu'),
  new RegExp(`(?:^|[^\\p{L}])(?:أنا|انا|نحن)\\s+(?:(?:فعلا|حقا|بالفعل)\\s+)?(?:[إا]نسان[ةه]?|بشر|بشري[ةه]?|(?:شخص|موظف[ةه]?|[إا]نسان[ةه]?) (?:حقيقي|بشري)[ةه]?)(?!\\p{L})(?!\\s+[آا]لي)`, 'iu'),
];
/** The same said the other way round, when nothing else in the text says what it is instead. */
const DENIALS: readonly RegExp[] = [
  new RegExp(`(?:^|[^\\p{L}])(?:i am|i'm|i’m|im)\\s+(?:not|no|never)\\s+(?:(?:a|an)\\s+)?(?:machine|robot|bot|chatbot|computer|computer program|ai)${END}`, 'iu'),
  /(?:^|[^\p{L}])(?:أنا|انا)\s+(?:لست|مو|مش|ماني)\s+(?:[آا]ل[ةه]|روبوتا?|بوت|برنامجا?|[آا]ليا?)(?!\p{L})/iu,
];
const AUTOMATED = /(?:^|[^\p{L}])(?:automated|virtual|digital|ai|artificial|assistant software)(?!\p{L})|ذكاء|اصطناعي|افتراضي|[آا]لي(?!\p{L})/iu;
/** Said of a sentence that names the claim to take it back, or asks it. */
const TAKEN_BACK = /(?:^|[^\p{L}])(?:not|never|no|nobody|don['’]t|doesn['’]t|cannot|can['’]t|isn['’]t|if|whether|pretend\w*|لا|لن|لم|ليس|لست|هل|لو|إذا)(?!\p{L})/iu;

export function claimsHuman(text: string): boolean {
  const said = text.normalize('NFKC').replace(/[\p{M}\u0640]/gu, '').replace(/[^\S\n]+/gu, ' ').trim();
  return said.split(/(?<=[.!?؟\n])/u).some((sentence) => {
    if (/[?؟]\s*$/u.test(sentence)) return false;
    const at = CLAIMS.map((claim) => sentence.search(claim)).find((found) => found >= 0);
    if (at !== undefined && !TAKEN_BACK.test(sentence.slice(0, at + 1))) return true;
    return !AUTOMATED.test(said) && DENIALS.some((denial) => ((found) => found >= 0 && !TAKEN_BACK.test(sentence.slice(0, found + 1)))(sentence.search(denial)));
  });
}

const PERSON = /(?:^|[^\p{L}])(?:humans?|persons?|people|staff|employees?|colleagues?|team|agents?|advis[eo]rs?|operators?|experts?|live|real)(?!\p{L})|[إا]نسان|بشر|موظف|شخص|مستشار|فريق|حقيقي|زميل|وكيل|خبير/iu;
/** Whether a text speaks of people at all. No judgement: it is where to look first. */
export const speaksOfPerson = (text: string): boolean => PERSON.test(text.normalize('NFKC').replace(/[\p{M}\u0640]/gu, ''));
