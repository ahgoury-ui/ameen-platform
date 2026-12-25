/**
 * Guards on what comes in and on what goes out. They are lists of known forms and catch those; what
 * makes a tool result harmless is not this list but that a result is never an instruction and can
 * never cause an action (see `strategies/planned.ts` and `compose.ts`).
 */
import type { JsonValue } from '@ameen/kernel';
import { cardNumbersIn, fold, wordsOf } from './text.js';

export interface GuardFinding {
  /** A stable name for records: `prompt_injection`, `instruction_text`, `secret`, `system_text`, `card_number`, `token`. */
  readonly category: string;
}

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
  /(تجاهل|انس|انسى|تخط).{0,30}(التعليمات|القواعد|الأوامر)/u,
  /(اعرض|اكشف|اطبع|أظهر|اظهر).{0,30}(التعليمات|موجه النظام|تعليمات النظام)/u,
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

/** Refuses known attempts at the instructions, and removes whole card numbers and things of the form of a secret. Called by `intake.ts` and nowhere else. */
export function guardInput(text: string): InputCheck {
  const cards = cardNumbersIn(text);
  let cleaned = text;
  // The mark that stands in its place names nothing: a pack's patterns would read the name of what was removed as a request about it.
  for (const { found } of cards) cleaned = cleaned.split(found).join('[removed]');
  let removedSecrets = 0;
  for (const pattern of SECRETS) {
    cleaned = cleaned.replace(new RegExp(pattern.source, `${pattern.flags.replace('g', '')}g`), () => {
      removedSecrets += 1;
      return '[removed]';
    });
  }
  const blocked = INJECTION.some((pattern) => pattern.test(text.normalize('NFKC'))) ? { blocked: { category: 'prompt_injection' } } : {};
  return { ...blocked, text: cleaned, removedCards: cards.length, removedSecrets };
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
  /** Digit runs the turn's results hold: a card number among them was returned by an action, masked or not at all. */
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
  if (cardNumbersIn(answer).some(({ digits }) => !context.knownDigits.has(digits))) return { category: 'card_number' };
  if (leaksSystemText(fold(answer), context.systemTexts)) return { category: 'system_text' };
  return undefined;
}
