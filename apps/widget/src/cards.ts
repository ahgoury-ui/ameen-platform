/**
 * The registry of components: what an answer names, drawn. A component says which of its values are
 * the list and how one line of it reads; whatever else came is shown as name and value, so a tenant's
 * system may send more, less or other fields than a pack expected. A component nobody registered, or
 * a version that is not known, is shown as its `fallbackText`.
 */
import { element, link, webAddress } from './dom.js';
import type { Texts } from './texts.js';
import type { Action, Json, JsonObject, Payload } from './types.js';

export interface CardTools {
  readonly document: Document;
  readonly locale: string;
  readonly texts: Texts;
  /** A button was pressed. Resolves to whether the answer to it arrived. */
  press(action: Action): Promise<boolean>;
  /** Takes the keyboard out of a card that was answered. */
  leave?(): void;
  /** The customer answered in the card itself. */
  say(text: string): Promise<boolean>;
}

interface Heading {
  readonly en: string;
  readonly ar: string;
}
interface Component {
  /** Used when neither the values nor the words of the answer have one. */
  readonly heading?: Heading;
  /** Names of the value that holds the list, the first that is there. */
  readonly list?: readonly string[];
  /** Names of the field that starts a line, and of the one that ends it. */
  readonly label?: readonly string[];
  readonly value?: readonly string[];
  readonly shown?: number;
  readonly warning?: boolean;
}

const LABELS = ['label', 'title', 'name', 'item', 'category', 'description', 'merchant'];
const VALUES = ['amount', 'available', 'balance', 'total', 'value', 'status', 'state', 'due'];
const HEADINGS = ['title', 'headline', 'question'];
const HIDDEN = new Set(['actionId', 'action', 'slot', 'type', 'component', 'version', 'customerId', 'expiresAt']);
const MAX_DEPTH = 3;
const SHOWN = 10;

/** Version 1 of every component. */
const COMPONENTS: Readonly<Record<string, Component>> = {
  confirmation: {},
  info_card: { list: ['items', 'results', 'steps'] },
  slot_input: {},
  slot_select: {},
  account_balance_summary: { heading: { en: 'Balance', ar: 'الرصيد' }, list: ['accounts'], label: ['label', 'name'], value: ['available', 'balance'] },
  transactions_list: { heading: { en: 'Transactions', ar: 'المعاملات' }, list: ['transactions'], label: ['merchant', 'description'], value: ['amount'], shown: 8 },
  spend_insight: { heading: { en: 'Spending', ar: 'الإنفاق' }, list: ['categories'], label: ['category', 'name'], value: ['amount'] },
  beneficiary_list: { heading: { en: 'Saved payees', ar: 'المستفيدون' }, list: ['beneficiaries', 'payees'], label: ['nickname', 'name'], value: ['iban', 'account'] },
  bill_payment_options: { heading: { en: 'Bills', ar: 'الفواتير' }, list: ['billers', 'bills'], label: ['biller', 'name'], value: ['due', 'amount'] },
  bill_payment_confirmation: { heading: { en: 'Bill payment', ar: 'دفع فاتورة' } },
  transfer_confirmation: { heading: { en: 'Transfer', ar: 'تحويل' } },
  card_control_panel: { heading: { en: 'Card', ar: 'البطاقة' }, list: ['cards'], label: ['label', 'name', 'card'], value: ['status', 'state'] },
  fraud_report_card: { heading: { en: 'Report', ar: 'بلاغ' }, warning: true },
  onboarding_progress: { heading: { en: 'Application', ar: 'الطلب' }, list: ['steps', 'items', 'documents'], label: ['label', 'name'], value: ['status', 'state'] },
  recommendation_card: { heading: { en: 'Suggestion', ar: 'اقتراح' }, list: ['items', 'options', 'products', 'recommendations'] },
  zakat_summary: { heading: { en: 'Zakat', ar: 'الزكاة' } },
  offers_showcase: { heading: { en: 'Offers', ar: 'العروض' }, list: ['offers'], label: ['title', 'merchant'], value: ['discount'] },
};
export const COMPONENT_NAMES: readonly string[] = Object.freeze(Object.keys(COMPONENTS));

const isObject = (value: Json | undefined): value is JsonObject => typeof value === 'object' && value !== null && !Array.isArray(value);
const isEmpty = (value: Json | undefined): boolean => value === undefined || value === null || value === '';
const own = (from: JsonObject, names: readonly string[]): string | undefined => names.find((name) => Object.hasOwn(from, name) && !isEmpty(from[name]));

/** `dueOn` and `due_on` read "Due on". */
export function humanise(name: string): string {
  const words = name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_.-]+/g, ' ').trim().toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** A text given per language, `{ "en": ..., "ar": ... }`, as packs write their titles. */
function perLanguage(value: Json, locale: string): string | undefined {
  if (!isObject(value) || typeof value['en'] !== 'string' || !Object.entries(value).every(([key, text]) => /^[a-z]{2}(-[A-Za-z]{2,4})?$/.test(key) && typeof text === 'string')) return undefined;
  const [language = ''] = locale.toLowerCase().split('-', 1);
  return String(Object.hasOwn(value, language) ? value[language] : value['en']);
}

class Drawing {
  readonly #tools: CardTools;
  /** Whether something was left out for want of room. */
  shortened = false;
  constructor(tools: CardTools) {
    this.#tools = tools;
  }

  plain(value: Json): string {
    const { locale, texts } = this.#tools;
    if (typeof value === 'number') return new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(value);
    if (typeof value === 'boolean') return value ? texts.yes : texts.no;
    if (typeof value !== 'string') return perLanguage(value, locale) ?? '';
    const day = /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T00:00:00Z`) : undefined;
    return day && !Number.isNaN(day.getTime()) ? new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' }).format(day) : value;
  }

  #cell(value: Json, depth: number): HTMLElement {
    const { document, texts } = this.#tools;
    const address = webAddress(value);
    if (address !== undefined) return link(document, address, new URL(address).host, texts.opensNew);
    if (typeof value !== 'object' || value === null || perLanguage(value, this.#tools.locale) !== undefined) return element(document, 'span', { text: this.plain(value), attributes: { dir: 'auto' } });
    if (depth >= MAX_DEPTH) {
      this.shortened = true;
      return element(document, 'span', { text: '…' });
    }
    return isObject(value) ? this.rows(value, depth + 1) : this.list(value as readonly Json[], {}, depth + 1);
  }

  /** Name and value, one pair on a line. */
  rows(values: JsonObject, depth = 0, except: readonly (string | undefined)[] = []): HTMLElement {
    const { document } = this.#tools;
    const pairs = Object.entries(values).filter(([name, value]) => !isEmpty(value) && !HIDDEN.has(name) && !except.includes(name));
    return element(document, 'dl', { className: 'rows' }, pairs.map(([name, value]) => element(document, 'div', { className: 'row' }, [element(document, 'dt', { text: humanise(name) }), element(document, 'dd', {}, [this.#cell(value, depth)])])));
  }

  list(items: readonly Json[], component: Component, depth = 0): HTMLElement {
    const { document, texts } = this.#tools;
    const shown = component.shown ?? SHOWN;
    const lines = items.slice(0, shown).map((item) => element(document, 'li', {}, isObject(item) ? this.#line(item, component, depth) : [this.#cell(item, depth)]));
    this.shortened ||= items.length > shown;
    if (items.length > shown) lines.push(element(document, 'li', { className: 'more', text: `+ ${this.plain(items.length - shown)} ${texts.more}` }));
    return items.length === 0 ? element(document, 'p', { text: texts.nothing }) : element(document, 'ul', { className: 'list' }, lines);
  }

  #line(item: JsonObject, component: Component, depth: number): HTMLElement[] {
    const { document } = this.#tools;
    const [label, value] = [own(item, component.label ?? LABELS), own(item, component.value ?? VALUES)];
    if (label === undefined) return [this.rows(item, depth + 1)];
    const first = element(document, 'div', { className: 'row' }, [
      element(document, 'strong', { text: this.plain(item[label] ?? ''), attributes: { dir: 'auto' } }),
      ...(value === undefined ? [] : [this.#cell(item[value] ?? '', depth + 1)]),
    ]);
    const hasMore = Object.keys(item).some((name) => name !== label && name !== value && !isEmpty(item[name]));
    return hasMore ? [first, this.rows(item, depth + 1, [label, value])] : [first];
  }

  /** The body of a card: its heading, its list, and the rest. The arguments of a request that waits for a yes are its rows. */
  body({ props, fallbackText }: Payload, component: Component, said: string): HTMLElement[] {
    const { document, locale } = this.#tools;
    const asked = isObject(props['arguments']) ? props['arguments'] : undefined;
    const named = own(props, HEADINGS);
    // In words, a result is its title and then a line for each value.
    const [title = '', ...lines] = fallbackText.split('\n');
    const heading = named === undefined ? lines.length > 0 && title !== '' ? title : component.heading?.[locale.toLowerCase().startsWith('ar') ? 'ar' : 'en'] : this.plain(props[named] ?? '');
    // A question or a title the answer has in words already is not said twice.
    const isSaid = named !== undefined && heading !== undefined && said.split('\n').includes(heading);
    const parts: HTMLElement[] = heading === undefined || isSaid ? [] : [element(document, 'h3', { text: heading, attributes: { dir: 'auto' } })];
    if (asked) return [...parts, this.rows(asked)];
    const listed = (component.list ?? []).find((name) => Array.isArray(props[name]));
    if (listed !== undefined) parts.push(this.list(props[listed] as readonly Json[], component));
    // The choices of a question are its buttons.
    const rest = this.rows(props, 0, [named, listed, ...(named === 'question' ? ['options'] : [])]);
    return rest.childNodes.length > 0 ? [...parts, rest] : parts;
  }
}

function answerField(tools: CardTools, payload: Payload): HTMLElement {
  const { document, texts } = tools;
  const field = element(document, 'input', { attributes: { type: 'text', autocomplete: 'off', maxlength: '2000', dir: 'auto', 'aria-label': String(payload.props['question'] ?? texts.messageLabel) } });
  const send = element(document, 'button', { className: 'primary', text: texts.send, attributes: { type: 'submit' } });
  const form = element(document, 'form', { className: 'answer' }, [field, send]);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const text = field.value.trim();
    if (text === '' || send.disabled) return;
    tools.leave?.();
    send.disabled = true;
    void tools.say(text).then((answered) => (send.disabled = answered));
  });
  return form;
}

/** One answer is taken per card: its buttons are out of use from the first press on, unless that did not arrive. */
export function buttonsOf(tools: CardTools, actions: readonly Action[]): HTMLElement {
  const { document, texts } = tools;
  const buttons: HTMLButtonElement[] = [];
  const parts = actions.flatMap((action): HTMLElement[] => {
    if (action.kind === 'link') {
      const address = webAddress(action.href);
      return address === undefined ? [] : [link(document, address, action.label, texts.opensNew)];
    }
    const button = element(document, 'button', { className: action.kind === 'confirm' ? 'primary' : 'plain', text: action.label, attributes: { type: 'button', dir: 'auto' }, onClick: () => {
      if (button.disabled) return;
      // The keyboard is not left on what can no longer be used: a browser would put it at the top of the page.
      tools.leave?.();
      for (const one of buttons) one.disabled = true;
      void tools.press(action).then((answered) => {
        for (const one of buttons) one.disabled = answered;
      });
    } });
    buttons.push(button);
    return [button];
  });
  return element(document, 'div', { className: 'buttons' }, parts);
}

export interface Card {
  readonly element: HTMLElement;
  /** Whether the card shows all that `fallbackText` says, so that the words need not repeat it. */
  readonly whole: boolean;
}

/** Draws one element of an answer. `said` is the text of the answer: what it says already is not said twice. */
export function drawCard(tools: CardTools, payload: Payload, said = ''): Card | undefined {
  const { document } = tools;
  const component = payload.version === 1 && Object.hasOwn(COMPONENTS, payload.component) ? COMPONENTS[payload.component] : undefined;
  const drawing = new Drawing(tools);
  let body: HTMLElement[] | undefined;
  try {
    body = component && isObject(payload.props) ? drawing.body(payload, component, said) : undefined;
  } catch {
    // What cannot be drawn is told in words.
  }
  const whole = body !== undefined && body.length > 0 && !drawing.shortened;
  // A question that is said already needs its buttons only.
  if (!body || (body.length === 0 && !payload.actions?.length)) body = said.includes(payload.fallbackText) ? [] : [element(document, 'p', { text: payload.fallbackText, attributes: { dir: 'auto' } })];
  if (component && payload.component === 'slot_input') body.push(answerField(tools, payload));
  if (payload.actions && payload.actions.length > 0) body.push(buttonsOf(tools, payload.actions));
  return body.length === 0 ? undefined : { whole, element: element(document, 'section', { className: component?.warning ? 'card warning' : 'card' }, body) };
}

/** The text of an answer without the lines its cards show whole. */
export function remainingText(text: string, shown: readonly string[]): string {
  let left = `\n${text}\n`;
  for (const words of shown) if (words !== '') left = left.replace(`\n${words}\n`, () => '\n');
  return left.trim();
}
