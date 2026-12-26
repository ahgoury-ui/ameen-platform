/**
 * The page's own style sheets, as far as they can hide text. A rule for a tag, a class, a name or
 * several of these on one element is read, in whatever block of conditions it stands, and is
 * judged like a style written into the tag. A sheet that is somewhere else is not fetched, and a
 * rule that depends on where an element stands or on what somebody does is not worked out: those
 * are counted, and whoever approves the text is told that it may hold what a visitor does not see.
 * A sheet may be written to be slow: it is read once, sign by sign, and only so much of it.
 */
import type { Pace } from '../common.js';
import { Colours, ruleHides } from './styles.js';

/** What has to be true of one element. */
interface Simple {
  readonly tag: string;
  readonly classes: readonly string[];
  readonly names: readonly string[];
}

/** Rules that are found by the same word. With more of them than this the word alone hides. */
const MOST_FOR_ONE = 40;
const MOST_NESTED = 32;
/** Blocks that hold no rules for elements, and the one for paper. */
const NOT_FOR_TEXT = /^@(?:font-face|(?:-\w+-)?keyframes|page|property|counter-style|font-feature-values|charset|namespace|media\s+print\s*$)/;
const SIMPLE = /^(\*|[a-z][\w-]*)?((?:[.#][\w\u0080-\uffff-]+)*)$/;
/** What is no text of the page or not its look at rest, and marks the reader knows by itself. */
const NO_TEXT = /(?::(?:before|after|-moz-placeholder|-ms-input-placeholder)|::(?:marker|placeholder|selection|backdrop|file-selector-button|-(?:webkit|moz|ms|o)-[\w-]+))$|^(?:\w+)?\[(?:hidden|aria-hidden(?:=["']?true["']?)?)\]$/;

/** What is read of all sheets of one page, in characters; the names of a rule count again for every block within it. */
export const MOST_READ = 1_000_000;
/** A longer one is not worked out. */
const MAX_SELECTOR = 300;

/** Where a comment, a text or an address that begins at `at` ends: whatever stands in one is no rule. 0: none begins. -1: it never ends. */
function endOfHeld(css: string, at: number): number {
  const sign = css[at];
  if (sign === '/' && css[at + 1] === '*') return ((end) => (end < 0 ? -1 : end + 2))(css.indexOf('*/', at + 2));
  if (sign === '<' && css.startsWith('<!--', at)) return at + 4;
  if (sign === '-' && css.startsWith('-->', at)) return at + 3;
  let [next, end] = [at + 1, sign];
  if ((sign === 'u' || sign === 'U') && css.slice(at, at + 4).toLowerCase() === 'url(') {
    [next, end] = [at + 4, ')'];
    while (css[next]?.trim() === '') next += 1;
    // The text within begins there and is read as one.
    if (css[next] === '"' || css[next] === "'") return 0;
  } else if (sign !== '"' && sign !== "'") return 0;
  for (; next < css.length; next += css[next] === '\\' ? 2 : 1) {
    if (css[next] === end) return next + 1;
    // A text ends with its line.
    if (end !== ')' && (css[next] === '\n' || css[next] === '\r' || css[next] === '\f')) return next;
  }
  return -1;
}

/** A block that is open. `within`: the elements it is for; none: nothing but conditions. */
interface Block {
  readonly within: readonly string[];
  readonly skipped: boolean;
  readonly declared: string[];
}

export class Sheets {
  /** Rules that hide, by a class, a name or a tag an element must have. */
  readonly #rules = new Map<string, Simple[]>();
  readonly colours = new Colours();
  /** Sheets and rules that may hide text and were not read. */
  unread = 0;
  #left = MOST_READ;

  /** Reads what stands between `<style>` and its end, once from its beginning to its end. */
  async read(sheet: string, pace: Pace): Promise<void> {
    const css = sheet.slice(0, Math.max(0, this.#left));
    this.#left -= css.length;
    if (css.length < sheet.length) this.unread += 1;
    const open: Block[] = [{ within: [], skipped: false, declared: [] }];
    let [at, from, said]: [number, number, string[]] = [0, 0, []];
    while (at <= css.length && open.length <= MOST_NESTED) {
      if (pace.due(1)) await pace.rest();
      const sign = css[at];
      const held = endOfHeld(css, at);
      if (held !== 0) {
        said.push(css.slice(from, at), sign === '"' || sign === "'" ? '""' : sign === 'u' || sign === 'U' ? 'url()' : ' ');
        if (held < 0) this.unread += 1;
        at = from = held < 0 ? css.length : held;
      } else if (sign === undefined || sign === '{' || sign === '}' || sign === ';') {
        this.#said([...said, css.slice(from, at)].join('').trim().toLowerCase(), sign, open);
        [said, at] = [[], at + 1];
        from = at;
      } else at += sign === '\\' && at + 1 < css.length ? 2 : 1;
    }
    if (open.length > MOST_NESTED) this.unread += 1;
  }

  /** What stood before `sign`, in the innermost block that is open. */
  #said(text: string, sign: string | undefined, open: Block[]): void {
    const { within, skipped, declared } = open.at(-1) as Block;
    if (sign === '{') {
      open.push({ within: text.startsWith('@') ? within : selectorsOf(text, within.length > 0), skipped: skipped || NOT_FOR_TEXT.test(text), declared: [] });
      return;
    }
    if (text.startsWith('@import')) this.unread += 1;
    else if (text !== '') declared.push(text);
    // An end closes one block, and the end of the sheet all of them. At the outermost level it closes nothing.
    while (sign !== ';' && open.length > 1) {
      this.#close(open.pop() as Block);
      if (sign === '}') return;
    }
  }

  #close({ within, skipped, declared }: Block): void {
    if (skipped || within.length === 0) return;
    const style = declared.join(';');
    this.colours.add(style);
    const judged = ruleHides(style);
    if (judged === 'shows') return;
    for (const selector of within) {
      this.#left -= selector.length;
      if (this.#left < 0) {
        this.unread += 1;
        return;
      }
      this.#hides(selector, judged === 'hides');
    }
  }

  #hides(selector: string, sure: boolean): void {
    const short = selector.length <= MAX_SELECTOR;
    if (short && NO_TEXT.test(selector)) return;
    const [whole, tag = '*', rest = ''] = (short && SIMPLE.exec(selector)) || [];
    if (whole === undefined || !sure) {
      this.unread += 1;
      return;
    }
    const marks = rest.match(/[.#][^.#]+/g) ?? [];
    const rule: Simple = { tag, classes: marks.filter((mark) => mark.startsWith('.')).map((mark) => mark.slice(1)), names: marks.filter((mark) => mark.startsWith('#')).map((mark) => mark.slice(1)) };
    const key = marks[0] ?? tag;
    const known = this.#rules.get(key) ?? [];
    if (known.length < MOST_FOR_ONE) this.#rules.set(key, [...known, rule]);
    else this.#rules.set(key, [{ tag: '*', classes: [], names: [] }]);
  }

  /** Whether a rule that was read hides this element. */
  hide(tag: string, name: string, classes: ReadonlySet<string>): boolean {
    if (this.#rules.size === 0) return false;
    const fits = (rule: Simple): boolean => (rule.tag === '*' || rule.tag === tag) && rule.names.every((one) => one === name) && rule.classes.every((one) => classes.has(one));
    return ['*', tag, `#${name}`, ...[...classes].map((one) => `.${one}`)].some((key) => this.#rules.get(key)?.some(fits));
  }
}

function selectorsOf(prelude: string, inRule: boolean): readonly string[] {
  const all = prelude.includes('(') ? [prelude] : prelude.split(',').map((one) => one.trim().replace(/\s+/g, ' ')).filter((one) => one !== '');
  // A rule within a rule is for an element at a certain place.
  return inRule ? all.map((one) => `& ${one}`) : all;
}
