/**
 * Addresses of pages and of mail, as they are written in running text. They are found as this one pattern finds them,
 * from left to right, the address of a page first where both begin at one place:
 *
 *   \b(?:https?:\/\/|www\.)[^\s<>"')\]]+|\b[\w.+-]+@[\w-]+(?:\.[\w-]+)+     (flags `giu`)
 *
 * The pattern itself is not run: it begins an address of mail again at every word in a row of words and dots, and reads
 * that row to its end each time, so a long row took a time that grew with the square of its length. Here every `@` is
 * looked at once: the row before it is walked back to where it begins, and what stands behind it is read once.
 */

export interface LinkPlace {
  readonly index: number;
  readonly text: string;
}

/** Where the address of a page begins, and how far it goes. It is read to its end only where it is taken: read from every start that an address of mail then comes before, a long row of both took a time that grew with its square. */
const PAGE_START = /\b(?:https?:\/\/|www\.)(?=[^\s<>"')\]])/giu;
const PAGE_REST = /[^\s<>"')\]]+/yu;
/** What `\w` is under the flags of the pattern. */
const WORD = /\w/iu;
const isWord = (char: string | undefined): boolean => char !== undefined && WORD.test(char);
/** The characters before the `@`, and those of a name behind it. */
const isLocal = (char: string | undefined): boolean => char === '.' || char === '+' || char === '-' || isWord(char);
const isHost = (char: string | undefined): boolean => char === '-' || isWord(char);

/** The address of mail around the `@` at a place that begins no earlier than `from`: at the first start of a word in the row before the `@`. */
function mailAt(text: string, at: number, from: number): LinkPlace | undefined {
  let start = at;
  while (start > from && isLocal(text[start - 1])) start -= 1;
  while (start < at && isWord(text[start - 1]) === isWord(text[start])) start += 1;
  if (start === at) return undefined;
  // Names with a dot between them, two at the least; a dot that no name follows ends the address before it.
  let end = at + 1;
  let names = 0;
  for (;;) {
    const name = end;
    while (isHost(text[end])) end += 1;
    if (end === name) return undefined;
    names += 1;
    if (text[end] !== '.' || !isHost(text[end + 1])) break;
    end += 1;
  }
  return names < 2 ? undefined : { index: start, text: text.slice(start, end) };
}

function pageAt(text: string, index: number, start: number): LinkPlace {
  PAGE_REST.lastIndex = index + start;
  PAGE_REST.exec(text);
  return { index, text: text.slice(index, PAGE_REST.lastIndex) };
}

/** Every address in a text, in the order they stand in. None lies inside another. */
export function linksIn(text: string): LinkPlace[] {
  const found: LinkPlace[] = [];
  let from = 0;
  let page: RegExpExecArray | null | undefined;
  let mail: LinkPlace | undefined;
  let at = text.indexOf('@');
  for (;;) {
    if (page === undefined || (page !== null && page.index < from)) {
      PAGE_START.lastIndex = from;
      page = PAGE_START.exec(text);
    }
    if (mail !== undefined && mail.index < from) mail = undefined;
    for (; mail === undefined && at !== -1; at = mail === undefined ? text.indexOf('@', at + 1) : at) {
      if (at >= from) mail = mailAt(text, at, from);
    }
    const next = page !== null && (mail === undefined || page.index <= mail.index) ? pageAt(text, page.index, page[0].length) : mail;
    if (next === undefined) return found;
    found.push(next);
    from = next.index + next.text.length;
  }
}
