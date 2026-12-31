/**
 * The answer of a turn as WhatsApp can show it. The words are those of the turn; what is added is
 * its notice, the text of a card that the answer does not hold already, and its sources. Choices
 * become buttons where three short ones are enough, and lists otherwise. Nothing is left out: a
 * label too long for its place stands whole in the text, with the number its row has.
 */
import type { Citation, ConfirmationRequest, Disclosure, HandoffMessage, TurnInput, TurnResponse, UiAction, UiPayload } from '@ameen/kernel';
import { LIMITS } from './limits.js';
import { splitText } from './split.js';
import { isArabic, words } from './words.js';

export interface Pressable {
  readonly id: string;
  readonly title: string;
}
export interface Row extends Pressable {
  readonly description?: string;
}
/** One message to the customer, before it has an address. */
export type OutMessage =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'buttons'; readonly text: string; readonly buttons: readonly Pressable[] }
  | { readonly kind: 'list'; readonly text: string; readonly button: string; readonly section: string; readonly rows: readonly Row[] }
  | { readonly kind: 'link'; readonly text: string; readonly label: string; readonly url: string };

export interface Choice {
  readonly label: string;
  readonly input: TurnInput;
}
/** What the buttons of an answer stand for. They belong to it and to no other. */
export interface Card {
  readonly id: string;
  readonly inputs: readonly TurnInput[];
}
export interface Shown {
  readonly messages: readonly OutMessage[];
  /** Not there when the answer has nothing to press. */
  readonly card?: Card;
}

const compact = (text: string): string => text.replace(/\s+/gu, ' ').trim();
/** Signs that are counted as somebody sees them are never more than these units. */
const fits = (text: string, most: number): boolean => text.length <= most;
const isWeb = (href: string | undefined): href is string => href !== undefined && URL.canParse(href) && ['https:', 'http:'].includes(new URL(href).protocol);

/** A button's id: the card it belongs to and its place there. */
export const buttonId = (card: string, index: number): string => `${card}.${index}`;
export function readButtonId(id: string): { readonly card: string; readonly index: number } | undefined {
  const found = /^([A-Za-z0-9_-]{8,64})\.(0|[1-9]\d{0,2})$/.exec(id);
  return found ? { card: found[1] as string, index: Number(found[2]) } : undefined;
}

/** The lines of a card that the answer does not say already, without the numbered lines whose words stand on a button. */
export function linesLeft(card: UiPayload, said: string, labels: ReadonlySet<string>): string[] {
  const has = new Set(said.split('\n').map(compact));
  if (compact(said).includes(compact(card.fallbackText))) return [];
  return card.fallbackText.split('\n').filter((line) => line.trim() !== '' && !has.has(compact(line)) && !labels.has(compact(line.replace(/^\d+\.\s/, ''))));
}

const inputOf = (action: UiAction): TurnInput => ({ kind: 'ui_action', actionId: action.id, ...(action.value === undefined ? {} : { value: action.value }) });

export function choicesOf(ui: readonly UiPayload[], confirmation: ConfirmationRequest | undefined, locale: string): Choice[] {
  const actions = ui.flatMap((payload) => payload.actions ?? []).filter(({ kind }) => kind !== 'link');
  const found = actions.map((action): Choice => ({ label: action.label, input: inputOf(action) }));
  // A confirmation whose card brought no buttons of its own is answered with its token.
  if (confirmation && !actions.some(({ kind }) => kind === 'confirm')) {
    const [yes, no] = isArabic(locale) ? ['تأكيد', 'إلغاء'] : ['Confirm', 'Cancel'];
    found.push({ label: yes, input: { kind: 'confirmation', token: confirmation.token, accepted: true } }, { label: no, input: { kind: 'confirmation', token: confirmation.token, accepted: false } });
  }
  return found;
}

function sourcesOf(citations: readonly Citation[], locale: string): string[] {
  const lines = [...new Set(citations.filter(({ kind }) => kind !== 'action_result').flatMap(({ title, uri }) => {
    const parts = [title, isWeb(uri) ? uri : undefined].filter((part) => part !== undefined && part !== '');
    return parts.length === 0 ? [] : [`- ${parts.join(': ')}`];
  }))];
  return lines.length === 0 ? [] : [[words('sources', locale), ...lines].join('\n')];
}

/** Texts as messages without anything to press. */
export const textMessages = (text: string): OutMessage[] => splitText(text, LIMITS.text).map((part) => ({ kind: 'text', text: part }));

/** Choices under the last part of a text. */
export function withChoices(text: string, choices: readonly Choice[], cardId: string, locale: string): Shown {
  if (choices.length === 0) return { messages: textMessages(text) };
  // Nobody can choose what has no name: it is given one by its place.
  const labels = choices.map(({ label }, index) => compact(label) || `${words('choice', locale)} ${index + 1}`);
  const card: Card = { id: cardId, inputs: choices.map(({ input }) => input) };
  const short = labels.length <= LIMITS.buttons && new Set(labels).size === labels.length && labels.every((label) => fits(label, LIMITS.buttonTitle));
  if (short) {
    const parts = splitText(text === '' ? words('chooseHere', locale) : text, LIMITS.text, LIMITS.buttonsText);
    const last = parts.pop() as string;
    return { card, messages: [...parts.map((part): OutMessage => ({ kind: 'text', text: part })), { kind: 'buttons', text: last, buttons: labels.map((title, index) => ({ id: buttonId(cardId, index), title })) }] };
  }
  const numbered = labels.some((label) => !fits(label, LIMITS.rowTitle));
  const rows = labels.map((label, index): Row => ({ id: buttonId(cardId, index), title: numbered ? String(index + 1) : label, ...(numbered && fits(label, LIMITS.rowDescription) ? { description: label } : {}) }));
  // What no row can hold whole is written out under the text.
  const written = numbered && labels.some((label) => !fits(label, LIMITS.rowDescription)) ? labels.map((label, index) => `${index + 1}. ${label}`).join('\n') : '';
  const parts = splitText([text, written].filter((one) => one !== '').join('\n\n') || words('chooseHere', locale), LIMITS.text, LIMITS.listText);
  const last = parts.pop() as string;
  const messages: OutMessage[] = parts.map((part) => ({ kind: 'text', text: part }));
  for (let from = 0; from < rows.length; from += LIMITS.rows) messages.push({ kind: 'list', text: from === 0 ? last : words('moreChoices', locale), button: words('choose', locale), section: words('options', locale), rows: rows.slice(from, from + LIMITS.rows) });
  return { card, messages };
}

/** A link under a text. The address is said nowhere else. */
export function withLink(text: string, label: string, url: string): OutMessage[] {
  const parts = splitText(text, LIMITS.text, LIMITS.linkText);
  const last = parts.pop() as string;
  return [...parts.map((part): OutMessage => ({ kind: 'text', text: part })), { kind: 'link', text: last, label, url }];
}

/** The words of a person, or of the platform about a request for one: who it is from, and then what they wrote. */
export const handoffText = ({ name, text }: Pick<HandoffMessage, 'name' | 'text'>): string => `${name}:\n${text}`;

export interface RenderOptions {
  /** Names the buttons of this answer: random, and used for no other. */
  readonly cardId: string;
  /** Sentences of the channel that stand before the answer. */
  readonly before?: readonly string[];
}

export const noticeText = (disclosure: Disclosure | undefined): string[] => (disclosure?.show === true && disclosure.text !== '' ? [disclosure.text] : []);

/** What people wrote is not in it: that goes by itself, each with its own id. */
export function renderReply(response: Pick<TurnResponse, 'text' | 'ui' | 'citations' | 'locale' | 'disclosure' | 'confirmation' | 'handoff'>, { cardId, before = [] }: RenderOptions): Shown {
  const { text, ui, citations, locale, confirmation, handoff } = response;
  const choices = choicesOf(ui, confirmation, locale);
  const labels = new Set(choices.map(({ label }) => compact(label)));
  const cards = [...ui, ...(confirmation ? [confirmation.summary] : [])];
  let said = text;
  for (const card of cards) said = [said, linesLeft(card, said, labels).join('\n')].filter((one) => one !== '').join('\n');
  const links = cards.flatMap(({ actions = [] }) => actions.flatMap(({ kind, label, href }) => (kind === 'link' && isWeb(href) ? [`${label}: ${href}`] : [])));
  const beside = [...new Set(links), ...sourcesOf(citations, locale), ...(handoff?.signIn === undefined ? [] : [handoff.signIn])];
  // A question stands at the end, under everything else that is said: its buttons stand there too.
  const own = [...before, ...(choices.length > 0 ? [...beside, said] : [said, ...beside])].filter((one) => one.trim() !== '');
  // A message that went to a person has no answer, and nothing is made up to stand in its place.
  if (own.length === 0) return { messages: [] };
  if (handoff?.leave) choices.push({ label: handoff.leave.label, input: { kind: 'ui_action', actionId: handoff.leave.id } });
  return withChoices([...noticeText(response.disclosure), ...own].join('\n\n'), choices, cardId, locale);
}
