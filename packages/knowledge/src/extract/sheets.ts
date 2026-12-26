/**
 * The page's own style sheets, as far as they can hide text. A rule for a tag, a class, a name or
 * several of these on one element is read, in whatever block of conditions it stands, and is
 * judged like a style written into the tag. A sheet that is somewhere else is not fetched, and a
 * rule that depends on where an element stands or on what somebody does is not worked out: those
 * are counted, and whoever approves the text is told that it may hold what a visitor does not see.
 */
import { ruleHides } from './styles.js';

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
/** What a browser puts before or after the text of the page, and marks the reader knows by itself. */
const NO_TEXT = /::?(?:before|after|marker|placeholder|selection|backdrop|first-line|first-letter)$|::[\w-]+(?:\([^)]*\))?$|^(?:\w+)?\[(?:hidden|aria-hidden(?:=["']?true["']?)?)\]$/;

/** Comments, texts and addresses: whatever stands in them is no rule. */
const HELD = /\/\*[^]*?(?:\*\/|$)|"(?:[^"\\\n]|\\[^])*"|'(?:[^'\\\n]|\\[^])*'|url\([^()"'\n]*\)/gi;

export class Sheets {
  /** Rules that hide, by a class, a name or a tag an element must have. */
  readonly #rules = new Map<string, Simple[]>();
  /** Sheets and rules that may hide text and were not read. */
  unread = 0;

  /** Reads what stands between `<style>` and its end. */
  read(sheet: string): void {
    const css = sheet.replace(HELD, (one) => (one.startsWith('/*') ? ' ' : one.startsWith('u') || one.startsWith('U') ? 'url()' : '""')).replace(/<!--|-->/g, ' ').toLowerCase();
    this.#block(css, 0, [], 0);
  }

  /** The rules from `from` to the end of the block they stand in, and where that is. `within`: what the block is for; empty: nothing but conditions. */
  #block(css: string, from: number, within: readonly string[], depth: number): number {
    const signs = /[{};]/g;
    let [at, declared] = [from, ''];
    for (;;) {
      signs.lastIndex = at;
      const found = signs.exec(css);
      const said = css.slice(at, found?.index ?? css.length).trim();
      if (found?.[0] === '{') {
        at = this.#opened(css, signs.lastIndex, said, within, depth);
        continue;
      }
      if (said.startsWith('@import')) this.unread += 1;
      else if (within.length > 0 && said !== '') declared += `${said};`;
      if (!found || found[0] === '}') {
        const judged = ruleHides(declared);
        if (judged !== 'shows') for (const selector of within) this.#hides(selector, judged === 'hides');
        // At the outermost level a lone end closes nothing.
        if (found && depth === 0) {
          at = signs.lastIndex;
          continue;
        }
        return found ? signs.lastIndex : css.length;
      }
      at = signs.lastIndex;
    }
  }

  #opened(css: string, from: number, prelude: string, within: readonly string[], depth: number): number {
    if (depth >= MOST_NESTED) {
      this.unread += 1;
      return css.length;
    }
    if (NOT_FOR_TEXT.test(prelude)) return endOf(css, from);
    if (prelude.startsWith('@')) return this.#block(css, from, within, depth + 1);
    const selectors = prelude.includes('(') ? [prelude] : prelude.split(',').map((one) => one.trim().replace(/\s+/g, ' ')).filter((one) => one !== '');
    // A rule within a rule is for an element at a certain place.
    return this.#block(css, from, within.length > 0 ? selectors.map((one) => `& ${one}`) : selectors, depth + 1);
  }

  #hides(selector: string, sure: boolean): void {
    if (NO_TEXT.test(selector)) return;
    const [whole, tag = '*', rest = ''] = SIMPLE.exec(selector) ?? [];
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
  hide(tag: string, name: string, classes: readonly string[]): boolean {
    if (this.#rules.size === 0) return false;
    const fits = (rule: Simple): boolean => (rule.tag === '*' || rule.tag === tag) && rule.names.every((one) => one === name) && rule.classes.every((one) => classes.includes(one));
    return ['*', tag, `#${name}`, ...classes.map((one) => `.${one}`)].some((key) => this.#rules.get(key)?.some(fits));
  }
}

/** Behind the block that is open at `from`. */
function endOf(css: string, from: number): number {
  const signs = /[{}]/g;
  signs.lastIndex = from;
  let open = 1;
  for (let found = signs.exec(css); found; found = signs.exec(css)) if ((open += found[0] === '{' ? 1 : -1) === 0) return signs.lastIndex;
  return css.length;
}
