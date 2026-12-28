/**
 * What runs inside a page under test: finding a thing by the role and the name that are read out for
 * it, and saying what is wrong with how the page looks. It is sent as text, so nothing here may use
 * anything of this module.
 */

/** Things by role and name, as somebody who asks for them would. */
function finding() {
  /** @param {Element} one */
  const seen = (one) => {
    const { width, height } = one.getBoundingClientRect();
    return width > 0 && height > 0 && one.checkVisibility({ checkVisibilityCSS: true, checkOpacity: true });
  };
  /** @type {Record<string, string>} */
  const ROLES = { A: 'link', BUTTON: 'button', SELECT: 'combobox', TEXTAREA: 'textbox', SUMMARY: 'summary', H1: 'heading', H2: 'heading', H3: 'heading', DIALOG: 'dialog', IFRAME: 'frame', LI: 'listitem', TR: 'row', IMG: 'img' };
  /** @param {Element} one */
  const roleOf = (one) => {
    const own = one.getAttribute('role');
    if (own) return own;
    if (one instanceof HTMLInputElement) return ['checkbox', 'radio'].includes(one.type) ? one.type : ['button', 'submit'].includes(one.type) ? 'button' : 'textbox';
    return ROLES[one.tagName] ?? one.tagName.toLowerCase();
  };
  /** @param {string | null | undefined} text */
  const flat = (text) => (text ?? '').replace(/\s+/g, ' ').trim();
  /** The accessible name, by the ways these pages use. @param {Element} one @returns {string} */
  const nameOf = (one) => {
    const by = one.getAttribute('aria-labelledby');
    if (by) return flat(by.split(/\s+/).map((id) => /** @type {Document | ShadowRoot} */ (one.getRootNode()).getElementById(id)?.textContent).join(' '));
    const label = flat(one.getAttribute('aria-label'));
    if (label) return label;
    if ('labels' in one && /** @type {HTMLInputElement} */ (one).labels?.length) return flat([.../** @type {NodeListOf<HTMLLabelElement>} */ (/** @type {HTMLInputElement} */ (one).labels)].map((each) => each.textContent).join(' '));
    if (one instanceof HTMLInputElement || one instanceof HTMLTextAreaElement || one instanceof HTMLSelectElement) return flat(one.title);
    return flat(one.textContent) || flat(one.getAttribute('alt')) || flat(/** @type {HTMLElement} */ (one).title);
  };
  /** @param {{ role?: string, name?: string, pattern?: string, flags?: string, exact?: boolean, within?: string, containing?: string, nth?: number }} wanted */
  const elementOf = ({ role, name, pattern, flags, exact = true, within, containing = '', nth = 0 }) => {
    const like = pattern === undefined ? undefined : new RegExp(pattern, flags);
    // What lies under an open dialog cannot be used.
    const open = [...document.querySelectorAll('dialog[open]')].at(-1);
    const roots = within === undefined ? [open ?? document.body] : [...document.querySelectorAll(within)].filter((root) => flat(root.textContent).includes(containing));
    const found = roots.flatMap((root) => [...root.querySelectorAll('*')]).filter((one) => {
      if (role !== undefined && roleOf(one) !== role) return false;
      const own = nameOf(one);
      return (name === undefined || (exact ? own === name : own.includes(name))) && (like === undefined || like.test(own)) && seen(one);
    });
    return found.at(nth);
  };
  /** Where it can be pressed; nothing while it is covered, off or still moving. @param {Parameters<typeof elementOf>[0]} wanted */
  const placeOf = (wanted) => {
    const one = elementOf(wanted);
    if (!one || /** @type {HTMLButtonElement} */ (one).disabled || one.getAttribute('aria-disabled') === 'true') return undefined;
    one.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    const { x, y, width, height } = one.getBoundingClientRect();
    const at = { x: x + width / 2, y: y + height / 2 };
    const top = document.elementFromPoint(at.x, at.y);
    return top && (one.contains(top) || top.contains(one) || (/** @type {HTMLInputElement} */ (one).labels && [.../** @type {any} */ (one).labels].some((label) => label.contains(top)))) ? at : undefined;
  };
  /** @param {Element} one */
  const describe = (one) => ({ role: roleOf(one), name: nameOf(one).slice(0, 120), seen: seen(one) });
  return { seen, roleOf, nameOf, elementOf, placeOf, describe };
}

/** @typedef {{ readonly parent: Element, readonly text: string, readonly boxes: readonly DOMRect[], readonly inSight: readonly DOMRect[] }} Piece */

/** The pieces of text that are seen, and where. @param {{ seen: (one: Element) => boolean }} using */
function reading({ seen }) {
  /** @param {Element} one */
  const where = (one) => `<${one.tagName.toLowerCase()}${one.className && typeof one.className === 'string' ? `.${one.className.replaceAll(' ', '.')}` : ''}> "${(one.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 60)}"`;
  /** @param {Element} one */
  const hidden = (one) => one.closest('.unseen, .skip, [aria-hidden="true"], script, style, option') !== null;
  /** What is seen of the inside of everything that scrolls around it. @param {Element} one */
  const windowOf = (one) => {
    const window = { left: -Infinity, right: Infinity, top: -Infinity, bottom: Infinity };
    for (let box = /** @type {Element | null} */ (one); box && box !== document.documentElement; box = box.parentElement) {
      const { overflowX, overflowY, position } = getComputedStyle(box);
      const edge = box.getBoundingClientRect();
      if (overflowX !== 'visible') Object.assign(window, { left: Math.max(window.left, edge.left), right: Math.min(window.right, edge.right) });
      if (overflowY !== 'visible') Object.assign(window, { top: Math.max(window.top, edge.top), bottom: Math.min(window.bottom, edge.bottom) });
      if (position === 'fixed') break;
    }
    return window;
  };
  /** The boxes of each piece of text that is seen. @param {Element} root */
  const texts = (root) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const found = /** @type {Piece[]} */ ([]);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const parent = node.parentElement;
      if (!parent || !node.textContent?.trim() || hidden(parent) || !seen(parent)) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      const window = windowOf(parent);
      const boxes = [...range.getClientRects()].filter(({ width, height }) => width > 1 && height > 1);
      // What is scrolled away is on top of nothing.
      found.push({ parent, text: node.textContent.trim(), boxes, inSight: boxes.filter(({ top, bottom, left, right }) => bottom > window.top + 4 && top < window.bottom - 4 && right > window.left + 4 && left < window.right - 4) });
    }
    return found;
  };
  return { where, hidden, texts };
}

/** How the text lies on the page. @param {{ seen: (one: Element) => boolean } & ReturnType<typeof reading>} using */
function laying({ seen, where, hidden }) {
  /** Text outside of the box that shows it, where nobody can scroll to it. @param {Piece} piece */
  const cutOff = ({ parent, boxes }) => {
    for (let box = /** @type {Element | null} */ (parent); box && box !== document.documentElement; box = box.parentElement) {
      const { overflowX, overflowY } = getComputedStyle(box);
      const edge = box.getBoundingClientRect();
      const [across, down] = [['hidden', 'clip'].includes(overflowX), ['hidden', 'clip'].includes(overflowY)];
      if (boxes.some((one) => (across && (one.left < edge.left - 2 || one.right > edge.right + 2)) || (down && (one.top < edge.top - 3 || one.bottom > edge.bottom + 3)))) return true;
      if (['auto', 'scroll'].includes(overflowX) || ['auto', 'scroll'].includes(overflowY)) return false;
    }
    const wide = document.documentElement.clientWidth;
    return boxes.some(({ left, right }) => left < -2 || right > wide + 2);
  };
  /** A word or a number that is continued on the next line. Codes may be, and what is longer than any word. @param {Element} root */
  const torn = (root) => {
    const found = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const parent = node.parentElement;
      if (!parent || hidden(parent) || !seen(parent) || parent.closest('code, pre, textarea')) continue;
      for (const { 0: word, index } of (node.textContent ?? '').matchAll(/[\p{L}\p{M}\p{N}]{2,}/gu)) {
        const range = document.createRange();
        if (word.length > 30) continue;
        range.setStart(node, index);
        range.setEnd(node, index + word.length);
        const tops = [...range.getClientRects()].filter(({ width }) => width > 1).map(({ top }) => top);
        if (Math.max(...tops) - Math.min(...tops) > 8) found.push(`torn apart: "${word}" in ${where(parent)}`);
      }
    }
    // A date is read as one, though it has spaces.
    for (const one of root.querySelectorAll('time')) {
      const tops = [...one.getClientRects()].map(({ top }) => top);
      if (seen(one) && !hidden(one) && tops.length > 1 && Math.max(...tops) - Math.min(...tops) > 8) found.push(`torn apart: ${where(one)}`);
    }
    return found;
  };
  /** The word on a button reaches over its edge or into it. @param {Piece[]} pieces */
  const squeezed = (pieces) => pieces.flatMap(({ parent, boxes }) => {
    const button = parent.closest('button, a.button');
    if (!button) return [];
    const [{ left, right }, { paddingLeft, paddingRight }] = [button.getBoundingClientRect(), getComputedStyle(button)];
    return boxes.some((one) => one.left < left + parseFloat(paddingLeft) / 2 || one.right > right - parseFloat(paddingRight) / 2) ? [`squeezed: ${where(button)}`] : [];
  });
  return { cutOff, torn, squeezed };
}

/** What is wrong with how the page looks and reads. @param {{ seen: (one: Element) => boolean, nameOf: (one: Element) => string } & ReturnType<typeof reading> & ReturnType<typeof laying>} using */
function looking({ seen, nameOf, where, hidden, texts, cutOff, torn, squeezed }) {
  /** Two pieces of text on top of each other. @param {Piece[]} pieces */
  const overlapping = (pieces) => {
    const found = [];
    const all = pieces.flatMap(({ parent, inSight }) => inSight.map((box) => ({ parent, box }))).sort((one, other) => one.box.top - other.box.top);
    for (const [at, one] of all.entries()) {
      for (const other of all.slice(at + 1)) {
        if (other.box.top >= one.box.bottom) break;
        if (one.parent === other.parent || one.parent.contains(other.parent) || other.parent.contains(one.parent)) continue;
        const across = Math.min(one.box.right, other.box.right) - Math.max(one.box.left, other.box.left);
        const down = Math.min(one.box.bottom, other.box.bottom) - Math.max(one.box.top, other.box.top);
        // The boxes of lines reach a little over their letters.
        if (across > 3 && down > Math.min(one.box.height, other.box.height) * 0.4) found.push(`overlaps: ${where(one.parent)} and ${where(other.parent)}`);
      }
    }
    return found;
  };
  /** @param {Piece[]} pieces */
  const wrongWay = (pieces) => {
    const found = getComputedStyle(document.documentElement).direction === 'rtl' ? [] : ['the page is not right to left'];
    if (!/^ar\b/.test(document.documentElement.lang)) found.push(`the language of the page is "${document.documentElement.lang}"`);
    for (const { parent, text } of pieces) {
      // What is typed goes the way of its first word.
      if (parent.closest('textarea')) continue;
      const block = parent.closest('p, h1, h2, h3, h4, li, dt, dd, th, td, label, button, summary, legend') ?? parent;
      const arabic = (text.match(/\p{Script=Arabic}/gu) ?? []).length;
      if (arabic > 3 && getComputedStyle(block).direction !== 'rtl') found.push(`Arabic from left to right: ${where(block)}`);
    }
    return found;
  };
  /** @param {{ rightToLeft: boolean }} expected */
  const faultsOf = ({ rightToLeft }) => {
    const root = [...document.querySelectorAll('dialog[open]')].at(-1) ?? document.body;
    const pieces = texts(root);
    const wide = document.documentElement;
    const found = pieces.filter(cutOff).map(({ parent }) => `cut off: ${where(parent)}`);
    if (wide.scrollWidth > wide.clientWidth + 1) found.push(`the page is wider than its window: ${wide.scrollWidth} of ${wide.clientWidth}`);
    found.push(...overlapping(pieces), ...torn(root), ...squeezed(pieces));
    if (rightToLeft) found.push(...wrongWay(pieces));
    else if (getComputedStyle(wide).direction !== 'ltr') found.push('the page is not left to right');
    for (const one of root.querySelectorAll('button, a[href], input:not([type="hidden"]), select, textarea, img, iframe, dialog[open]')) if (seen(one) && nameOf(one) === '') found.push(`has no name: ${one.outerHTML.slice(0, 120)}`);
    for (const one of root.querySelectorAll('button, input:not([type="hidden"]), select, summary')) {
      const { width, height } = one.getBoundingClientRect();
      if (seen(one) && !hidden(one) && (width < 20 || height < 20)) found.push(`too small to press: ${where(one)} ${Math.round(width)}x${Math.round(height)}`);
    }
    const ids = [...document.querySelectorAll('[id]')].map(({ id }) => id);
    found.push(...ids.filter((id, at) => ids.indexOf(id) !== at).map((id) => `two things have the id ${id}`));
    if (rightToLeft) found.push(...pieces.filter(({ parent, text }) => /\p{Script=Arabic}\p{M}*,|^,(?!\S)/u.test(text) && !parent.closest('textarea, code, pre')).map(({ parent }) => `a comma of another script: ${where(parent)}`));
    if (/\bundefined\b|\[object Object\]|\bNaN\b/.test(/** @type {HTMLElement} */ (root).innerText)) found.push('it shows what only a program says: undefined, NaN or [object Object]');
    return [...new Set(found)];
  };
  return { faultsOf };
}

export const IN_PAGE = `const found = (${String(finding)})();
const { seen, roleOf, nameOf, elementOf, placeOf, describe } = found;
const read = { ...found, ...(${String(reading)})(found) };
const { faultsOf } = (${String(looking)})({ ...read, ...(${String(laying)})(read) });`;
