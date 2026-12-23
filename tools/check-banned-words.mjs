/**
 * Banned-word check (build plan, Part 2 rules 7 and 14; docs/decisions/0002-banned-words.md).
 * Usage: node tools/check-banned-words.mjs [--root <dir>]
 * A line number of 0 means the word is in the name of the file or directory.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  FORBIDDEN_CLAIMS,
  INDUSTRY_WORDS,
  JOINED_NOUNS,
  SEPARATOR,
  STEMS_ANYWHERE,
  STEMS_BEFORE_NOUN,
} from './lib/banned-words.mjs';
import { isTestFile, listRepositoryFiles, report, rootFromArgs } from './lib/files.mjs';

/** The plan quotes the forbidden claims; the list and its test must spell them out. */
const CLAIMS_EXEMPT = /^(docs\/plan\/|tools\/lib\/banned-words\.mjs$|tools\/tests\/check-banned-words(-scope)?\.test\.ts$)/;

/** Formats that hold no readable text. Every other file is scanned, whatever bytes it contains. */
const BINARY = /\.(png|jpe?g|gif|webp|avif|ico|bmp|woff2?|ttf|otf|eot|pdf|zip|gz|tgz|wasm|mp[34]|webm|wav|ogg|docx|xlsx|pptx)$/i;

/** @typedef {{ term: string, pattern: RegExp }} Rule */

/**
 * @param {string} term
 * @param {string} pattern matched as a whole word, ignoring case
 * @returns {Rule}
 */
function rule(term, pattern) {
  return { term, pattern: new RegExp(`(?<![a-z])(?:${pattern})(?![a-z])`, 'gi') };
}

const industryRules = [
  ...INDUSTRY_WORDS.map((term) => rule(term, `${term.replaceAll(' ', `${SEPARATOR}*`)}(?:e?s)?`)),
  ...STEMS_ANYWHERE.map((term) => ({ term, pattern: new RegExp(term, 'gi') })),
  ...STEMS_BEFORE_NOUN.map((term) => rule(term, `[a-z]*${term}(?:${JOINED_NOUNS.join('|')})s?`)),
];
const claimRules = FORBIDDEN_CLAIMS.map(({ term, pattern }) => rule(term, pattern));

/**
 * Separates the words of camelCase identifiers. Line breaks are kept, so line numbers stay true.
 * @param {string} text
 */
function splitIdentifiers(text) {
  return text.replace(/([a-z0-9])(?=[A-Z])/g, '$1 ').replace(/([A-Z])(?=[A-Z][a-z])/g, '$1 ');
}

/**
 * @param {string} text
 * @param {Rule[]} rules
 * @returns {{ term: string, line: number }[]}
 */
function findTerms(text, rules) {
  // Both spellings are searched: splitting finds bankName, the original finds mixed case such as HoTel.
  const found = [text, splitIdentifiers(text)].flatMap((variant) =>
    rules.flatMap(({ term, pattern }) =>
      [...variant.matchAll(pattern)].map((match) => ({ term, line: variant.slice(0, match.index).split('\n').length })),
    ),
  );
  const unique = new Map(found.map((entry) => [`${entry.line}:${entry.term}`, entry]));
  return [...unique.values()].sort((a, b) => a.line - b.line);
}

/**
 * The rules that apply to a file or directory.
 * @param {string} path
 */
function rulesFor(path) {
  const industry = path.startsWith('packages/') && !isTestFile(path) ? industryRules : [];
  return CLAIMS_EXEMPT.test(path) ? industry : [...industry, ...claimRules];
}

const root = rootFromArgs();
const files = listRepositoryFiles(root);
/** @type {string[]} */
const violations = files.length === 0 ? ['.:0: no files found; nothing was checked'] : [];
/** @type {Set<string>} */
const seenPaths = new Set();

for (const file of files) {
  const segments = file.split('/');
  for (const [index, segment] of segments.entries()) {
    const path = segments.slice(0, index + 1).join('/');
    if (seenPaths.has(path)) continue;
    seenPaths.add(path);
    for (const { term } of findTerms(segment, rulesFor(path))) violations.push(`${path}:0: ${term}`);
  }
  if (BINARY.test(file)) continue;
  // Without its NUL bytes, UTF-16 text reads like any other.
  const text = readFileSync(join(root, file), 'utf8').replaceAll('\0', '');
  for (const { term, line } of findTerms(text, rulesFor(file))) {
    violations.push(`${file}:${line}: ${term}`);
  }
}
report('banned words', violations, `${files.length} files`);
