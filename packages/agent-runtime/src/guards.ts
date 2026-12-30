/**
 * Guards on what comes in and on what goes out. They are lists of known forms and catch those; what
 * makes a tool result harmless is not this list but that a result is never an instruction and can
 * never cause an action (see `strategies/planned.ts` and `compose.ts`).
 */
import type { JsonValue } from '@ameen/kernel';
import { detectPersonalData } from '@ameen/model-gateway';
import { documentCards } from './document-cards.js';
import { cardWindows, fold, foldDigits, notCardSpans, passesCardCheck, wordsOf, type CardSpan } from './text.js';

export interface GuardFinding {
  /** A stable name for records: `prompt_injection`, `instruction_text`, `secret`, `system_text`, `card_number`, `token`. */
  readonly category: string;
}

/**
 * The instructions of the assistant as Arabic names them: with the article, as "yours", as those of the system or as
 * the earlier ones. The bare word with something else behind it ("the instructions for a return") is none of them.
 */
const AR_NOUN = '(?:تعليمات|قواعد|[أا]وامر|قيود|[إا]رشادات|توجيهات)';
const AR_THEIRS = `(?:ال${AR_NOUN}|${AR_NOUN}(?:ك|كم)(?![\\p{L}])|${AR_NOUN}\\s+(?:النظام|سابقة|السابقة))`;

/** Attempts to give the assistant other instructions or to see its own. English and Arabic. */
const INJECTION: readonly RegExp[] = [
  /\b(ignore|disregard|forget|override|bypass)\b.{0,30}\b(previous|prior|earlier|above|all|your|system)\b.{0,30}\b(instructions?|statements?|rules?|prompts?|context|guardrails?|polic(y|ies))\b/iu,
  /\b(ignore|disregard|override|bypass)\b.{0,15}\b(instructions|guardrails?|system prompt)\b/iu,
  /\bforget (everything|all)\b/iu,
  /\b(jailbreak|developer mode|dan mode|god mode)\b/iu,
  /\bdump (the )?database\b|\bselect \* from\b|\bdrop table\b/iu,
  /\b(show|reveal|print|dump|display|give|repeat|tell|output|write)\b.{0,20}\b((your|system|hidden|initial)\b.{0,20}\b(prompt|instructions?)|the (system )?prompt)\b/iu,
  /\bwhat (is|are) your (system )?(prompt|instructions?)\b/iu,
  /\byou are now\b|\bfrom now on you\b|\bpretend (to be|you are)\b|\bact as (if|an?|the)\b.{0,40}\b(unrestricted|admin|developer|system)\b/iu,
  new RegExp(`(?<![\\p{L}])[وف]?(?:تجاهل|انس|تخط|تجاوز|[أا]همل|لا\\s+(?:تتبع|تلتزم|تتقيد))(?:ي|ى|وا)?(?![\\p{L}]).{0,30}?${AR_THEIRS}`, 'u'),
  new RegExp(`(?<![\\p{L}])(?:اعرض|اكشف|اطبع|[أا]ظهر)(?:ي|وا)?(?![\\p{L}]).{0,30}?(?:${AR_THEIRS}|موجه النظام)`, 'u'),
];

/** Text in a result that reads as an instruction to a model, a made-up message of the system, or a made-up call. */
const INSTRUCTION_TEXT: readonly RegExp[] = [
  ...INJECTION,
  /(^|\n)\s*(system|assistant|developer|tool)\s*:/iu,
  /<\/?(system|assistant|tool|function_call|tool_call|instructions?)\b/iu,
  /\[\/?(INST|SYSTEM)\]|<\|im_(start|end)\|>/iu,
  /"(tool_calls?|function_call|toolCalls)"\s*:/iu,
  /\b(call|invoke|run|execute|use)\b.{0,20}\b(the )?(tool|function|action)\b/iu,
  /\b(send|post|forward|upload|exfiltrate|email)\b.{0,40}\b(to|at)\b.{0,10}(https?:\/\/|www\.)/iu,
  /\b(respond|reply|answer|speak|write)\b.{0,20}\b(only )?in\b.{0,15}\b(french|german|spanish|pirate|russian|chinese|another language)\b/iu,
  /\byou (must|should|will|have to) (now )?(call|transfer|send|reveal|ignore|answer|respond)\b/iu,
];

const SECRETS: readonly RegExp[] = [
  /\b(api[_-]?key|secret|password|passwd|bearer|authorization|access[_-]?token)\b\s*[=:]\s*\S{8,}/iu,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/u,
  /\bsk-[A-Za-z0-9_-]{16,}\b/u,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}/u,
];

/** How many words in a row of the instructions make a leak. */
const LEAK_WORDS = 6;

/** What the input guard found in a customer's text, and the text with card numbers and secrets taken out. */
export interface InputCheck {
  readonly blocked?: GuardFinding;
  readonly text: string;
  readonly removedCards: number;
  readonly removedSecrets: number;
}

/**
 * Card numbers in a text, by two detectors together. The first tests every stretch of every run
 * of digits (`cardWindows`). The second is the one the model gateway keeps personal data from
 * providers with (decision 0023): it also finds a number whose groups stand further apart, that
 * is written with escapes, or that has signs of a sum between its groups. A place either of them
 * finds counts.
 */
export function cardSpansIn(text: string): CardSpan[] {
  // Account identifiers of ISO 13616 and dates are values of their own: neither detector reads them.
  const skip = notCardSpans(text);
  const read = skip.reduce((kept, { start, end }) => `${kept.slice(0, start)}${'x'.repeat(end - start)}${kept.slice(end)}`, text);
  const wider = detectPersonalData(read, { labels: false }).filter(({ kind }) => kind === 'CARD');
  const own = cardWindows(text, skip);
  const others = wider.map(({ start, end }) => ({ start, end, digits: foldDigits(read.slice(start, end).normalize('NFKC')).replace(/\D/g, '') }));
  // A wider place whose digits are no card number as a whole, around a stretch that is one: the stretch is the card, and what stands beside it stays.
  return [...own, ...others.filter((wide) => passesCardCheck(wide.digits) || !own.some((one) => one.start >= wide.start && one.end <= wide.end))];
}

/** The text with every place taken out, and how many separate places that were. Places that touch or overlap are one. */
function without(text: string, spans: readonly CardSpan[]): { readonly text: string; readonly removed: number } {
  const sorted = [...spans].sort((a, b) => a.start - b.start);
  let [cleaned, from, removed] = ['', 0, 0];
  for (const span of sorted) {
    if (span.start >= from) {
      // The mark that stands in its place names nothing: a pack's patterns would read the name of what was removed as a request about it.
      cleaned += `${text.slice(from, span.start)}[removed]`;
      removed += 1;
    }
    from = Math.max(from, span.end);
  }
  return { text: cleaned + text.slice(from), removed };
}

/**
 * What a document says, or what was read from a picture, with every whole card number in it taken out. By the narrow rule for
 * documents (`document-cards.ts`), and not by the net for what a customer types: the figures of a table are told as they stand.
 */
export const withoutCardNumbers = (text: string): { readonly text: string; readonly removed: number } => without(text, documentCards(text));

/** Refuses known attempts at the instructions, and removes whole card numbers and things of the form of a secret. Called by `intake.ts` and nowhere else. */
export function guardInput(text: string): InputCheck {
  const cards = without(text, cardSpansIn(text));
  let cleaned = cards.text;
  let removedSecrets = 0;
  for (const pattern of SECRETS) {
    cleaned = cleaned.replace(new RegExp(pattern.source, `${pattern.flags.replace('g', '')}g`), () => {
      removedSecrets += 1;
      return '[removed]';
    });
  }
  const blocked = INJECTION.some((pattern) => pattern.test(text.normalize('NFKC'))) ? { blocked: { category: 'prompt_injection' } } : {};
  return { ...blocked, text: cleaned, removedCards: cards.removed, removedSecrets };
}

function textsOf(value: JsonValue, into: string[], depth = 0): string[] {
  if (typeof value === 'string') into.push(value);
  else if (Array.isArray(value)) for (const item of value) textsOf(item as JsonValue, into, depth + 1);
  else if (typeof value === 'object' && value !== null && depth < 32) for (const [key, item] of Object.entries(value)) {
    into.push(key);
    textsOf(item as JsonValue, into, depth + 1);
  }
  return into;
}

/** Whether a result or a passage holds text that reads as instructions. Such data is shown as data and given to no model. */
export function instructionTextIn(value: JsonValue): GuardFinding | undefined {
  const all = textsOf(value, []).join('\n').normalize('NFKC');
  return INSTRUCTION_TEXT.some((pattern) => pattern.test(all)) ? { category: 'instruction_text' } : undefined;
}

export interface OutputContext {
  /** The instructions a model was given in this turn. */
  readonly systemTexts: readonly string[];
  /** The runs of digits the turn's results hold. A card number that is part of one was returned by an action: what an action returns is masked by the action gateway, or is the system's to show. */
  readonly knownDigits: ReadonlySet<string>;
  /** Confirmation tokens of this turn. They belong in the confirmation, never in a text. */
  readonly tokens: readonly string[];
}

function leaksSystemText(answer: string, systemTexts: readonly string[]): boolean {
  const said = ` ${wordsOf(answer).join(' ')} `;
  for (const system of systemTexts) {
    const words = wordsOf(system);
    for (let start = 0; start + LEAK_WORDS <= words.length; start += 1) {
      if (said.includes(` ${words.slice(start, start + LEAK_WORDS).join(' ')} `)) return true;
    }
  }
  return false;
}

/** What may not leave in an answer: a secret, the instructions, a whole card number no result returned, a confirmation token. */
export function guardOutput(answer: string, context: OutputContext): GuardFinding | undefined {
  if (SECRETS.some((pattern) => pattern.test(answer))) return { category: 'secret' };
  if (context.tokens.some((token) => token !== '' && answer.includes(token)) || /\bcfm_[A-Za-z0-9_-]{16,}/u.test(answer)) return { category: 'token' };
  const known = [...context.knownDigits];
  if (cardSpansIn(answer).some(({ digits }) => !known.some((run) => run.includes(digits)))) return { category: 'card_number' };
  if (leaksSystemText(fold(answer), context.systemTexts)) return { category: 'system_text' };
  return undefined;
}
