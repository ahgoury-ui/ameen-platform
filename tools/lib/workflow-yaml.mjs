/**
 * Reads the part of YAML that the workflows of this repository are written in, and refuses the rest: a check
 * that passes over what it does not understand would be none. No library, because none of ours has one
 * (AGENTS.md, rule 5); tools/chart/workflows.chart.ts compares it with the reader Helm has.
 *
 * Taken: maps and lists by indentation, lists and maps in brackets on one line, text with or without quotes,
 * and blocks after `|` and `>`. Refused: anchors, tags, tabs, several documents, a key that is there twice.
 */

/** @typedef {{ indent: number, text: string, line: number }} Line */
/** Text, a number, true or false, null, a list or a map. @typedef {any} Yaml */

/** @param {number} line @param {string} why @returns {never} */
const refuse = (line, why) => {
  throw new Error(`line ${line}: ${why}`);
};

/** Without a comment at its end. A `#` counts only after a space and outside of quotes. @param {string} text */
function withoutComment(text) {
  let quote = '';
  for (let at = 0; at < text.length; at += 1) {
    const char = text[at] ?? '';
    if (quote !== '') quote = char === quote ? '' : quote;
    else if ((char === '"' || char === "'") && (at === 0 || /[\s[{,:]/.test(text[at - 1] ?? ''))) quote = char;
    else if (char === '#' && (at === 0 || /\s/.test(text[at - 1] ?? ''))) return text.slice(0, at).trimEnd();
  }
  return text.trimEnd();
}

/** @param {string} text @param {number} line @returns {Yaml} */
function scalar(text, line) {
  if (text === '' || text === '~' || text === 'null') return null;
  if (text === 'true' || text === 'false') return text === 'true';
  if (/^-?(?:0|[1-9]\d*)$/.test(text)) return Number(text);
  if (text.startsWith("'")) return /^'(?:[^']|'')*'$/.test(text) ? text.slice(1, -1).replaceAll("''", "'") : refuse(line, `quotes: ${text}`);
  if (text.startsWith('"')) return /^"(?:[^"\\]|\\["\\nt])*"$/.test(text) ? JSON.parse(text) : refuse(line, `quotes: ${text}`);
  if (/^[&*!|>%@`?]/.test(text) || /^[-:](?:\s|$)/.test(text) || /:(?:\s|$)/.test(text)) return refuse(line, `not taken here: ${text}`);
  return text;
}

/** What stands between commas, quotes and brackets kept whole. @param {string} text @param {number} line */
function between(text, line) {
  const parts = [''];
  let [quote, depth] = ['', 0];
  for (const char of text) {
    if (quote !== '') quote = char === quote ? '' : quote;
    else if (char === '"' || char === "'") quote = char;
    else if ('[{'.includes(char)) depth += 1;
    else if (']}'.includes(char)) depth -= 1;
    if (char === ',' && quote === '' && depth === 0) parts.push('');
    else parts[parts.length - 1] += char;
  }
  if (quote !== '' || depth !== 0) refuse(line, `brackets or quotes are open: ${text}`);
  return parts.map((part) => part.trim()).filter((part, at) => part !== '' || at < parts.length - 1);
}

/** @param {string} text @param {number} line @returns {Yaml} */
function inline(text, line) {
  if (text.startsWith('[')) return text.endsWith(']') ? between(text.slice(1, -1), line).map((part) => inline(part, line)) : refuse(line, `a list goes over its line: ${text}`);
  if (text.startsWith('{')) {
    if (!text.endsWith('}')) refuse(line, `a map goes over its line: ${text}`);
    /** @type {{ [key: string]: Yaml }} */
    const map = {};
    for (const part of between(text.slice(1, -1), line)) {
      const [, key, value] = /^([\w./-]+|"[^"]*"):(?:\s+(.*))?$/.exec(part) ?? refuse(line, `not a pair: ${part}`);
      put(map, String(scalar(key ?? '', line)), inline(value ?? '', line), line);
    }
    return map;
  }
  return scalar(text, line);
}

/** @param {{ [key: string]: Yaml }} map @param {string} key @param {Yaml} value @param {number} line */
function put(map, key, value, line) {
  if (Object.hasOwn(map, key) || key === '__proto__') refuse(line, `${key} is there twice`);
  map[key] = value;
}

class Reader {
  at = 0;

  /** @param {string} source */
  constructor(source) {
    this.raw = source.replaceAll('\r\n', '\n').split('\n');
  }

  /** The next line that says something, without moving on. @returns {Line | undefined} */
  peek() {
    for (; this.at < this.raw.length; this.at += 1) {
      const text = this.raw[this.at] ?? '';
      if (/^\s*(?:#|$)/.test(text)) continue;
      const indent = text.length - text.trimStart().length;
      if (text.slice(0, indent).includes('\t')) refuse(this.at + 1, 'a tab');
      if (/^(?:---|\.\.\.)/.test(text)) refuse(this.at + 1, 'more than one document');
      return { indent, text: withoutComment(text.slice(indent)), line: this.at + 1 };
    }
    return undefined;
  }

  /** The text of a block after `|` or `>`, which stands deeper than `outer`. @param {number} outer @param {string} header @param {number} line */
  block(outer, header, line) {
    const [, kind, chomp] = /^([|>])([-+]?)$/.exec(header) ?? refuse(line, `not taken here: ${header}`);
    /** @type {string[]} */
    const lines = [];
    let deep = -1;
    for (; this.at < this.raw.length; this.at += 1) {
      const text = this.raw[this.at] ?? '';
      const indent = text.length - text.trimStart().length;
      if (text.trim() !== '' && indent <= outer) break;
      if (deep < 0 && text.trim() !== '') deep = indent;
      if (text.trim() !== '' && indent < deep) refuse(this.at + 1, 'a block that is not straight');
      lines.push(text.slice(Math.max(deep, 0)));
    }
    if (chomp === '+') refuse(line, `not taken here: ${header}`);
    while (lines.at(-1)?.trim() === '') lines.pop();
    if (kind === '>' && lines.some((text) => text === '' || text.startsWith(' '))) refuse(line, 'a folded block with empty or deeper lines');
    return `${lines.join(kind === '|' ? '\n' : ' ')}${chomp === '-' ? '' : '\n'}`;
  }

  /** What follows a key or a dash on its line, or stands below it. @param {string} rest @param {number} indent @param {number} line @param {boolean} inMap @returns {Yaml} */
  valueOf(rest, indent, line, inMap) {
    if (/^[|>]/.test(rest)) return this.block(indent, rest, line);
    if (rest !== '') {
      const after = this.peek();
      if (after && after.indent > indent) refuse(after.line, 'text that goes on over its line');
      return inline(rest, line);
    }
    const next = this.peek();
    if (!next || next.indent < indent || (next.indent === indent && !(inMap && /^-(?:\s|$)/.test(next.text)))) return null;
    return this.node(next.indent);
  }

  /** @param {number} indent @returns {Yaml} */
  node(indent) {
    const first = this.peek();
    if (!first) return null;
    const isList = /^-(?:\s|$)/.test(first.text);
    /** @type {Yaml[]} */
    const list = [];
    /** @type {{ [key: string]: Yaml }} */
    const map = {};
    for (let next = this.peek(); next && next.indent >= indent; next = this.peek()) {
      const { text, line } = next;
      if (next.indent !== indent || /^-(?:\s|$)/.test(text) !== isList) {
        if (next.indent === indent && !isList) refuse(line, 'a list in the middle of a map');
        if (next.indent === indent) break;
        refuse(line, 'deeper than what is before it');
      }
      if (isList) {
        const dash = /^-\s*/.exec(text)?.[0].length ?? 1;
        const rest = text.slice(dash);
        if (/^(?:[\w./-]+|"[^"]*"):(?:\s|$)/.test(rest)) {
          // A map that begins on the line of the dash: the same line again, without the dash.
          this.raw[this.at] = `${' '.repeat(indent + dash)}${(this.raw[this.at] ?? '').slice(indent + dash)}`;
          list.push(this.node(indent + dash));
        } else {
          this.at += 1;
          list.push(this.valueOf(rest, indent, line, false));
        }
        continue;
      }
      const [, key, rest] = /^([\w./-]+|"[^"]*"):(?:\s+(.*))?$/.exec(text) ?? refuse(line, `not a key: ${text}`);
      this.at += 1;
      put(map, String(key).replace(/^"(.*)"$/, '$1'), this.valueOf(rest ?? '', indent, line, true), line);
    }
    return isList ? list : map;
  }
}

/** @param {string} source @returns {Yaml} */
export function readWorkflow(source) {
  const reader = new Reader(source);
  const first = reader.peek();
  if (first && first.indent !== 0) refuse(first.line, 'the first line is indented');
  const whole = reader.node(0);
  const left = reader.peek();
  return left ? refuse(left.line, 'not understood') : whole;
}
