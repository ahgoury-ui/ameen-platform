/** Building the page. Text goes in as text: nothing in the widget turns a string into markup. */
export interface Parts {
  readonly className?: string;
  readonly text?: string;
  readonly attributes?: Readonly<Record<string, string>>;
  readonly onClick?: () => void;
}

export function element<K extends keyof HTMLElementTagNameMap>(document: Document, tag: K, { className, text, attributes = {}, onClick }: Parts = {}, children: readonly HTMLElement[] = []): HTMLElementTagNameMap[K] {
  const made = document.createElement(tag);
  if (className !== undefined) made.className = className;
  if (text !== undefined) made.textContent = text;
  for (const [name, value] of Object.entries(attributes)) made.setAttribute(name, value);
  if (onClick) made.addEventListener('click', onClick);
  made.append(...children);
  return made;
}

/** The address when it is one of the web, and nothing else: no script and no data address becomes a link. */
export function webAddress(value: unknown): string | undefined {
  if (typeof value !== 'string' || !/^https?:\/\//i.test(value)) return undefined;
  try {
    return new URL(value).href;
  } catch {
    return undefined;
  }
}

export function link(document: Document, href: string, text: string, hint: string): HTMLElement {
  return element(document, 'a', { text, attributes: { href, target: '_blank', rel: 'noopener noreferrer', title: hint } });
}
