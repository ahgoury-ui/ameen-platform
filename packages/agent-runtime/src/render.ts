/**
 * Answers built from results, without a model: the title of the action and the values of its
 * result under their own field names. Nothing is added that the result does not hold, so such an
 * answer cannot state a figure of its own. Questions and choices are built here too.
 */
import type { ActionDef, JsonValue, Locale, SlotDef, UiAction, UiPayload } from '@ameen/kernel';
import { say } from './messages.js';
import type { ToolView } from './pack-view.js';
import { humanise, isLocalizedText, isRecord, listed, localized, wholeStart } from './text.js';

const MAX_ITEMS = 5;
const MAX_FIELDS = 8;
const MAX_DEPTH = 3;
const MAX_CHARS = 1500;
/** Stands where a result goes on and is not shown further. It is punctuation to the check of grounding, and states nothing. */
const GOES_ON = '…';
/** Not among the engine's sentences: a yes of its own would let the same word of a model pass as one of them. */
const YES = { en: 'yes', ar: 'نعم' };
const NO = { en: 'no', ar: 'لا' };

const label = (key: string): string => {
  const words = humanise(key);
  return words.charAt(0).toUpperCase() + words.slice(1);
};

function plain(value: JsonValue, locale: Locale): string | undefined {
  if (typeof value === 'string') return value === '' ? undefined : value;
  if (typeof value === 'number') return String(value);
  if (typeof value === 'boolean') return localized(value ? YES : NO, locale);
  if (isLocalizedText(value)) return localized(value, locale);
  return undefined;
}

/** One item of a list on one line: its plain values, with their names when there are several. */
function inline(value: JsonValue, locale: Locale): string {
  const direct = plain(value, locale);
  if (direct !== undefined) return direct;
  if (!isRecord(value)) return '';
  const fields = Object.entries(value).flatMap(([key, item]) => {
    const text = plain(item, locale);
    return text === undefined ? [] : [`${humanise(key)} ${text}`];
  });
  return listed(fields.slice(0, MAX_FIELDS), locale);
}

function lines(value: JsonValue, locale: Locale, depth: number, into: string[]): void {
  if (!isRecord(value) || depth > MAX_DEPTH) return;
  for (const [key, item] of Object.entries(value)) {
    const direct = plain(item, locale);
    if (direct !== undefined) into.push(`${label(key)}: ${direct}`);
    else if (Array.isArray(item)) {
      into.push(`${label(key)}: ${item.length}`);
      for (const entry of item.slice(0, MAX_ITEMS)) {
        const text = inline(entry as JsonValue, locale);
        if (text !== '') into.push(`- ${text}`);
      }
    } else if (isRecord(item)) {
      into.push(`${label(key)}:`);
      lines(item, locale, depth + 1, into);
    }
  }
}

/**
 * The answer for a result, as text, of at most `MAX_CHARS` characters behind the title. A result that is one long text
 * is cut where no word, no number in groups and nothing of the form of a secret is halved (`wholeStart`), so the guards
 * read all of what is shown; a result of fields is cut at a line. Wherever something is left out, the sign that it goes
 * on stands there: the answer does not pass for the whole result.
 */
export function textOfResult(action: ActionDef, result: JsonValue, locale: Locale): string {
  const title = localized(action.title, locale);
  const direct = plain(result, locale);
  if (direct !== undefined) {
    const start = wholeStart(direct, MAX_CHARS);
    return start.length === direct.length ? `${title}: ${direct}` : `${title}: ${start.trimEnd()}${GOES_ON}`;
  }
  const body: string[] = [];
  if (Array.isArray(result)) lines({ items: result }, locale, 0, body);
  else lines(result, locale, 0, body);
  const kept: string[] = [];
  let size = title.length;
  for (const line of body) {
    size += line.length + 1;
    if (size > MAX_CHARS) break;
    kept.push(line);
  }
  if (body.length === 0) return say('done', locale, { title });
  return [title, ...kept, ...(kept.length < body.length ? [GOES_ON] : [])].join('\n');
}

/** The pack's component for a result, when it names one. A channel that cannot draw it shows the text. */
export function uiOfResult(tool: ToolView | undefined, result: JsonValue, text: string): UiPayload[] {
  if (!tool?.ui) return [];
  return [{ component: tool.ui.component, version: tool.ui.version, props: isRecord(result) ? result : { value: result }, fallbackText: text }];
}

export const CANCEL_VALUE = Object.freeze({ cancel: true });

function cancelAction(locale: Locale): UiAction {
  return { id: 'cancel', label: locale.startsWith('ar') ? 'إلغاء' : 'Cancel', kind: 'cancel', value: CANCEL_VALUE };
}

/** The question for a slot: the pack's prompt, or one made of its description. */
export function questionFor(slot: SlotDef, locale: Locale): string {
  return localized(slot.prompt, locale) || say('askValue', locale, { title: slot.description || humanise(slot.name) });
}

/** A question with its choices, or with a field to type in. Each choice sends the slot and the value back. */
export function uiOfQuestion(action: ActionDef, slot: SlotDef, options: readonly string[], locale: Locale): UiPayload {
  const question = questionFor(slot, locale);
  const choices = options.length > 0 ? options : (slot.type === 'enum' ? (slot.values ?? []) : []);
  if (choices.length === 0) {
    return { component: 'slot_input', version: 1, props: { action: action.id, slot: slot.name, type: slot.type, question }, fallbackText: question, actions: [cancelAction(locale)] };
  }
  const actions: UiAction[] = choices.map((value, index) => ({ id: `choice-${index + 1}`, label: value, kind: 'reply', value: { slot: slot.name, value } }));
  return {
    component: 'slot_select', version: 1, props: { action: action.id, slot: slot.name, question, options: [...choices] },
    fallbackText: `${question}\n${choices.map((value, index) => `${index + 1}. ${value}`).join('\n')}`, actions: [...actions, cancelAction(locale)],
  };
}

/** Choices between requests, when a text could mean several. Each sends the request back. */
export function uiOfChoices(choices: readonly { readonly action: string; readonly title: string }[], locale: Locale): UiPayload {
  const question = say('whichOne', locale);
  return {
    component: 'slot_select', version: 1, props: { question, options: choices.map(({ title }) => title) },
    fallbackText: `${question}\n${choices.map(({ title }, index) => `${index + 1}. ${title}`).join('\n')}`,
    actions: choices.map(({ action, title }, index) => ({ id: `choice-${index + 1}`, label: title, kind: 'reply' as const, value: { choose: action } })),
  };
}
