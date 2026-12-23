/**
 * Size check (build plan, Part 2 rule 11): files up to 400 lines, functions up to 60.
 * Test files are exempt from the function limit, because a suite is one long callback.
 * Usage: node tools/check-size.mjs [--root <dir>]
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { isCodeFile, isTestFile, listFiles, report, rootFromArgs } from './lib/files.mjs';
import { lineOf, parse } from './lib/imports.mjs';

const MAX_FILE_LINES = 400;
const MAX_FUNCTION_LINES = 60;
const SOURCE_DIRECTORIES = ['packages', 'apps', 'packs', 'tools'];

/** @param {ts.SignatureDeclaration} node */
function nameOf(node) {
  if (ts.isConstructorDeclaration(node)) return 'constructor';
  const named = node.name ?? (ts.isVariableDeclaration(node.parent) || ts.isPropertyAssignment(node.parent) ? node.parent.name : undefined);
  return named?.getText() ?? '(anonymous)';
}

/**
 * @param {ts.SourceFile} source
 * @returns {string[]}
 */
function longFunctions(source) {
  /** @type {string[]} */
  const found = [];
  /** @param {ts.Node} node */
  const visit = (node) => {
    if (ts.isFunctionLike(node) && 'body' in node && node.body) {
      const start = lineOf(source, node);
      const lines = source.getLineAndCharacterOfPosition(node.end).line + 2 - start;
      if (lines > MAX_FUNCTION_LINES) {
        found.push(`${source.fileName}:${start}: function ${nameOf(node)} has ${lines} lines (limit ${MAX_FUNCTION_LINES})`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

const root = rootFromArgs();
const files = SOURCE_DIRECTORIES.flatMap((directory) => listFiles(root, directory)).filter(isCodeFile);
const violations = files.flatMap((path) => {
  const text = readFileSync(join(root, path), 'utf8');
  const lines = text.replace(/\n$/, '').split('\n').length;
  const tooLong = lines > MAX_FILE_LINES ? [`${path}:1: file has ${lines} lines (limit ${MAX_FILE_LINES})`] : [];
  return isTestFile(path) ? tooLong : [...tooLong, ...longFunctions(parse(path, text))];
});
report('size', violations, `${files.length} source files`);
