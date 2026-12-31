/**
 * As much of a page as the widget uses, for tests without a browser. What would read a string as
 * markup throws, so a test that draws anything proves that none of it is used.
 */
type Listener = (event: Record<string, unknown>) => void;
const refuse = (what: string): never => {
  throw new Error(`the widget used ${what}`);
};

export class FakeElement {
  readonly tagName: string;
  readonly attributes = new Map<string, string>();
  readonly listeners = new Map<string, Listener[]>();
  readonly dataset: Record<string, string> = {};
  readonly styles = new Map<string, string>();
  readonly style = { setProperty: (name: string, value: string) => void this.styles.set(name, value) };
  childNodes: FakeElement[] = [];
  className = '';
  value = '';
  disabled = false;
  focused = 0;
  title = '';
  type = '';
  src = '';
  lang = '';
  contentWindow: unknown;
  #text = '';

  constructor(tag: string) {
    this.tagName = tag;
  }
  get children(): FakeElement[] {
    return this.childNodes;
  }
  get textContent(): string {
    return this.#text + this.childNodes.map(({ textContent }) => textContent).join('');
  }
  set textContent(text: string) {
    this.childNodes = [];
    this.#text = text;
  }
  set innerHTML(_: string) {
    refuse('innerHTML');
  }
  set outerHTML(_: string) {
    refuse('outerHTML');
  }
  insertAdjacentHTML(): void {
    refuse('insertAdjacentHTML');
  }
  setAttribute(name: string, value: string): void {
    if (/^on|^style$/i.test(name)) refuse(`the attribute ${name}`);
    this.attributes.set(name, value);
  }
  append(...children: FakeElement[]): void {
    if (children.some((child) => !(child instanceof FakeElement))) refuse('something that is no element');
    this.childNodes.push(...children);
  }
  replaceChildren(...children: FakeElement[]): void {
    this.childNodes = [...children];
  }
  addEventListener(type: string, listener: Listener): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  dispatch(type: string, event: Record<string, unknown> = {}): void {
    for (const listener of this.listeners.get(type) ?? []) listener({ preventDefault: () => undefined, ...event });
  }
  click(): void {
    if (!this.disabled) this.dispatch('click');
  }
  focus(): void {
    this.focused += 1;
  }
  scrollIntoView(): void {}

  /** Every element below this one, itself included, in reading order. */
  all(tag?: string): FakeElement[] {
    const found = [this as FakeElement, ...this.childNodes.flatMap((child) => child.all())];
    return tag === undefined ? found : found.filter(({ tagName }) => tagName === tag);
  }
  button(text: string): FakeElement {
    return this.all('button').findLast(({ textContent }) => textContent === text) ?? refuse(`no button ${text}: ${this.all('button').map(({ textContent }) => textContent).join(', ')}`);
  }
}

export class FakeDocument extends FakeElement {
  readonly documentElement = new FakeElement('html');
  readonly body = new FakeElement('body');
  readonly made: FakeElement[] = [];
  currentScript: FakeElement | null = null;
  constructor() {
    super('#document');
  }
  createElement(tag: string): FakeElement {
    const made = new FakeElement(tag);
    this.made.push(made);
    return made;
  }
  write(): void {
    refuse('document.write');
  }
}

/** The fake where the widget expects the real one. */
export const asDocument = (document: FakeDocument): Document => document as unknown as Document;
export const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 5));
