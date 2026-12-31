/**
 * What was heard, and what it may be taken for. Somebody else made the words of a sound, and may
 * have made them wrong: so a yes by voice is one only in plain words, heard surely, to the very
 * question that had been spoken to its end. Everything that only sounds like an answer is asked
 * again. Decision 0125.
 */
import type { Heard } from '@ameen/kernel';
import type { Ending } from './context.js';
import { say, sayings } from './messages.js';
import type { Verdict } from './question.js';
import type { OpenQuestion, Part, TurnContext } from './types.js';

/** Below this nothing is made of what was heard. */
export const HEARD_AT_ALL = 0.5;
/** From this on it can be a yes. */
export const HEARD_SURELY = 0.8;
/** So often something unclear may be heard to one question. Then no yes is taken by voice any more. */
export const UNCLEAR_AT_MOST = 2;

/** Plain consent, as the whole of what was said. Not here: ok, sure, yeah, تمام, طيب. People say those to show that they listen. */
const CLEAR = new Set([
  'yes', 'yes please', 'yes confirm', 'yes i confirm', 'yes go ahead', 'yes do it', 'confirm', 'i confirm', 'confirmed',
  'نعم', 'نعم من فضلك', 'نعم اؤكد', 'نعم اوافق', 'نعم موافق', 'اجل', 'اؤكد', 'اوافق', 'موافق', 'تاكيد',
]);
/** Words of which nothing but nodding is made. */
const NODDING = new Set('yes yeah yep yup ya ok okay sure fine right alright good great correct please confirm confirmed proceed i go ahead do it that this is now well thanks نعم اجل ايوه اي ايه اوكي حسنا حاضر تمام طيب ماشي صح صحيح موافق اوافق اؤكد تاكيد اكد من فضلك'.split(' '));
const HUM = /^(?:u+h+|h+u+h+|u+m+|h+u*m+|m{2,}|m+h+m*|e+r+m*|a+h+|o+h+|ا+ه+|ه+م+|م{2,})$/u;

const plain = (text: string): string => text.normalize('NFKC').toLowerCase().replace(/[\u064b-\u065f\u0640]/gu, '').replace(/[أإآ]/gu, 'ا').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const wordsOf = (text: string): string[] => plain(text).split(' ').filter((word) => word !== '');

/** Plain consent and nothing else. A question mark makes a question of it. */
export const saysYesClearly = (text: string): boolean => !/[?؟]/u.test(text) && CLEAR.has(plain(text));
const onlyNods = (words: readonly string[]): boolean => words.every((word) => NODDING.has(word) || HUM.test(word));
const onlyHums = (words: readonly string[]): boolean => words.every((word) => HUM.test(word));

/** Whether it is a piece of the question itself: the loudspeaker, heard by the microphone. One word is not enough to tell. */
function echoes(words: readonly string[], question: OpenQuestion | undefined): boolean {
  return words.length > 1 && question?.text !== undefined && ` ${plain(question.text)} `.includes(` ${words.join(' ')} `);
}

export interface Open {
  readonly question?: OpenQuestion;
  /** It asks for a value, and not for a yes. */
  readonly value: boolean;
  /** The message was sent after the reply that asked. */
  readonly arrived: boolean;
}

/** What something that was spoken is to the open question. A no is taken whenever it comes: nothing can come of it. */
export function heardAs({ certainty, after }: Heard, text: string, { question, value, arrived }: Open): Verdict {
  const words = wordsOf(text);
  const asksYes = question !== undefined && !value;
  if (asksYes && (sayings.no(text) || sayings.cancel(text))) return { as: 'answer', accepted: false };
  if (onlyHums(words) || (certainty !== undefined && certainty < HEARD_AT_ALL) || echoes(words, question)) return { as: 'unclear' };
  if (!question) return { as: 'new' };
  if (value) return { as: 'answer' };
  if (!onlyNods(words)) return { as: 'new' };
  const yes = saysYesClearly(text) && certainty !== undefined && certainty >= HEARD_SURELY && after === question.id && arrived && (question.unclear ?? 0) < UNCLEAR_AT_MOST;
  return yes ? { as: 'answer', accepted: true } : { as: 'unclear' };
}

/**
 * The answer to something that was spoken begins with what was understood, wherever something was
 * looked up or a figure is in it. A question for a yes says its values itself, and what was not
 * understood is not repeated.
 */
export function readBack(ctx: TurnContext, parts: readonly Part[], ending: Ending): Ending {
  const { input } = ctx.request;
  if (input.kind !== 'text' || !input.heard || ctx.unclear === true || ctx.guard !== undefined || input.text.trim() === '') return ending;
  if (ctx.strategy === 'confirmation' || parts.every(({ outcome }) => outcome === 'confirmation' || outcome === 'queued')) return ending;
  const { response, trace } = ending;
  if (response.receiptIds.length === 0 && !/\p{N}/u.test(input.text)) return ending;
  return { response: { ...response, text: `${say('heard', ctx.locale, { text: input.text.replace(/\s+/gu, ' ').trim() })}\n${response.text}` }, trace };
}
