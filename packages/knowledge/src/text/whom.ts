/**
 * For whom something is. A paragraph about a pool may say in its next sentence that children need
 * an adult, and then holds every word of "the children's pool" without speaking of one. So a thing
 * that is asked about as somebody's has to be said to be theirs, and one that is asked about for
 * somebody has to stand in one sentence with them.
 */
import { foldText, foldedWords, stem, termsOf } from './words.js';
import { marksOf } from './marks.js';
import { sentencesOf } from './sentences.js';

const PEOPLE: Readonly<Record<string, string>> = {
  child: 'child children childrens kid kids minor minors baby babies toddler toddlers teen teens teenager teenagers infant infants junior juniors boy boys girl girls طفل طفله اطفال الاطفال للاطفال والاطفال لاطفال اولاد الاولاد للاولاد صغار الصغار للصغار رضيع الرضع للرضع',
  woman: 'woman women womens lady ladies female نساء النساء للنساء سيدات السيدات للسيدات',
  man: 'man men mens gentlemen male رجال الرجال للرجال',
  student: 'student students pupil pupils طالب طلاب الطلاب للطلاب الطلبه للطلبه',
  senior: 'senior seniors elderly pensioner pensioners retired متقاعدين المتقاعدين للمتقاعدين المسنين للمسنين كبار',
  staff: 'staff employee employees worker workers موظف موظفين الموظفين للموظفين العاملين للعاملين',
  member: 'member members عضو اعضاء الاعضاء للاعضاء',
  group: 'group groups family families عايله عايلات العايلات للعايلات مجموعه مجموعات المجموعات للمجموعات',
};
const KIND = new Map(Object.entries(PEOPLE).flatMap(([kind, words]) => words.split(' ').map((word) => [foldText(word), kind] as const)));

export const peopleIn = (folded: string): string | undefined => KIND.get(folded);

/** `beside`: the thing is said to be theirs. `before`: it stands right after the word for them, which may be a verb. `with`: both are in one sentence. */
export type Near = 'beside' | 'before' | 'with';
/** One name for a word for people and a thing, by how near they stand. */
export const forWhom = (near: Near, kind: string, term: string): string => `#${near} ${kind} ${term}`;

/** Between a thing and those it is for: "the pool for the children". */
const LINKS = new Set(['for', 'of', 'the', 'all', 'our', 'your']);

function* besideIn(sentence: string): Generator<string> {
  const words = foldedWords(sentence);
  for (const [at, word] of words.entries()) {
    const kind = KIND.get(word);
    if (kind === undefined) continue;
    const theirs = words[at + 1] === 's' || word.endsWith('ens');
    const arabic = /\p{Script=Arabic}/u.test(word);
    const after = words.slice(words[at + 1] === 's' ? at + 2 : at + 1);
    // "Children's swimming pool" is a pool for children, and "children swim" is not.
    if (theirs) for (const thing of after.slice(0, 2)) yield forWhom('beside', kind, stem(thing));
    else if (after[0] !== undefined && !arabic) yield forWhom('before', kind, stem(after[0]));
    let back = at - 1;
    while (LINKS.has(words[back] ?? '')) back -= 1;
    if (words[back] !== undefined) yield forWhom('beside', kind, stem(words[back] as string));
  }
}

/** What a text says of people, sentence by sentence. */
export function* saidOfPeople(text: string): Generator<string> {
  for (const sentence of sentencesOf(text)) {
    const kinds = new Set(foldedWords(sentence).flatMap((word) => KIND.get(word) ?? []));
    if (kinds.size === 0) continue;
    yield* besideIn(sentence);
    const said = new Set([...termsOf(sentence), ...marksOf(sentence)]);
    for (const kind of kinds) for (const term of said) yield forWhom('with', kind, term);
  }
}
