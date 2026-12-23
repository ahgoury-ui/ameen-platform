/**
 * Banned-word check (build plan, Part 2 rules 7 and 14; docs/decisions/0002-banned-words.md).
 * Usage: node tools/check-banned-words.mjs [--root <dir>]
 * A line number of 0 means the word is in the name of the file or directory.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isTestFile, listFiles, report, rootFromArgs } from './lib/files.mjs';
import { FORBIDDEN_CLAIMS, INDUSTRY_WORDS } from './lib/banned-words.mjs';

/** The plan quotes the forbidden claims; the list and its test must spell them out. */
const CLAIMS_EXEMPT = /^(docs\/plan\/|tools\/lib\/banned-words\.mjs$|tools\/tests\/check-banned-words\.test\.ts$)/;

/** What may separate the words of one term: spaces, line breaks, dashes, comment markers. */
const SEPARATOR = '[\\s_*/#>\\u2010-\\u2015-]*';

/** @typedef {{ term: string, pattern: RegExp }} Rule */

/**
 * @param {string} term
 * @param {string} suffix
 * @returns {Rule}
 */
function rule(term, suffix) {
  const words = term.split(/[\s-]/).join(SEPARATOR);
  return { term, pattern: new RegExp(`(?<![a-z])${words}${suffix}(?![a-z])`, 'gi') };
}

const industryRules = INDUSTRY_WORDS.map((term) => rule(term, '(?:e?s)?'));
const claimRules = FORBIDDEN_CLAIMS.map((term) => rule(term, ''));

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
const files = listFiles(root);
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
  const content = readFileSync(join(root, file));
  if (content.includes(0)) continue; // binary
  for (const { term, line } of findTerms(content.toString('utf8'), rulesFor(file))) {
    violations.push(`${file}:${line}: ${term}`);
  }
}
report('banned words', violations, `${files.length} files`);
