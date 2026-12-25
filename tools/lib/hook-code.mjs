/**
 * What the code of a pack's hooks may not say. Hooks get their arguments and their tables and work
 * something out; they have no business with the clock, chance, the network, the environment or
 * code made from text. Only named things may be used, so what is not listed here is refused.
 *
 * This is a lint. It stops accidents and plain attempts, and does not make a hook a sandbox: hook
 * code runs with the rights of the process and is reviewed and signed. Decision 0036.
 */
import ts from 'typescript';
import { globalResolver, isValueReference, literalText, unwrap } from './hidden-access.mjs';
import { lineOf } from './imports.mjs';

/** @typedef {{ line: number, problem: string }} HookProblem */

/** The globals a hook may use. Everything else that a file does not declare is refused. */
const GLOBALS = new Set(['undefined', 'NaN', 'Infinity', 'Object', 'Array', 'String', 'Number', 'Boolean', 'BigInt', 'Math', 'JSON', 'Map', 'Set', 'RegExp', 'Promise', 'Error', 'TypeError', 'RangeError', 'isNaN', 'isFinite', 'parseInt', 'parseFloat']);
/** Those that may also be handed on as they are, as in `list.map(Number)`. */
const VALUES = new Set(['undefined', 'NaN', 'Infinity', 'String', 'Number', 'Boolean', 'BigInt', 'isNaN', 'isFinite', 'parseInt', 'parseFloat']);
/** Names of members that lead from any value to the code or the globals behind it, or to chance. */
const MEMBERS = new Set(['constructor', 'prototype', '__proto__', '__defineGetter__', '__defineSetter__', '__lookupGetter__', '__lookupSetter__', 'getPrototypeOf', 'setPrototypeOf', 'getOwnPropertyDescriptor', 'getOwnPropertyDescriptors', 'getOwnPropertyNames', 'defineProperty', 'defineProperties', 'prepareStackTrace', 'captureStackTrace', 'mainModule', 'getBuiltinModule', 'random', 'caller', 'callee']);
/** What a hook may use, beside types, of the packages it may import. */
const IMPORTS = new Set(['PlatformError', 'ErrorCodes', 'isPlainObject', 'canonicalJson', 'patternProblem']);
const PACKAGES = /^@ameen\//;

/**
 * @param {ts.SourceFile} source
 * @returns {HookProblem[]}
 */
export function hookProblems(source) {
  const isGlobal = globalResolver(source);
  /** @type {Map<string, HookProblem>} */
  const found = new Map();
  /** @param {ts.Node} node */
  const visit = (node) => {
    // Types are gone when the code runs.
    if (ts.isTypeNode(node) && !ts.isExpressionWithTypeArguments(node)) return;
    if (ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)) return;
    const problem = problemOf(node, isGlobal);
    const line = lineOf(source, node);
    if (problem) found.set(`${line}`, { line, problem });
    ts.forEachChild(node, visit);
  };
  visit(source);
  return [...found.values()];
}

/**
 * @param {ts.Node} node
 * @param {(node: ts.Node) => boolean} isGlobal
 * @returns {string | undefined}
 */
function problemOf(node, isGlobal) {
  if (ts.isIdentifier(node)) return identifierProblem(node, isGlobal);
  if (ts.isMetaProperty(node)) return `a hook may not use ${node.getText()}`;
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return moduleProblem(node);
  if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword && isText(node.arguments[0])) return 'a hook imports at the top of the file only';
  if (ts.isElementAccessExpression(node)) return keyProblem(node.argumentExpression);
  if (ts.isComputedPropertyName(node)) return keyProblem(node.expression);
  if (ts.isStringLiteralLike(node) && MEMBERS.has(node.text)) return `a hook may not name ${node.text}`;
  return undefined;
}

/** @param {ts.Node | undefined} node */
const isText = (node) => node !== undefined && ts.isStringLiteralLike(node);

/**
 * @param {ts.Identifier} node
 * @param {(node: ts.Node) => boolean} isGlobal
 * @returns {string | undefined}
 */
function identifierProblem(node, isGlobal) {
  const name = node.text;
  if (MEMBERS.has(name)) return `a hook may not name ${name}`;
  // `import(…)` and `require(…)` with a name are read by the import check.
  if (!isValueReference(node) || !isGlobal(node)) return undefined;
  if (!GLOBALS.has(name)) return `a hook may not use ${name}: it is not among the globals a hook may use`;
  if (VALUES.has(name) || isUsedInPlace(node)) return isWritten(node) ? `a hook may not change ${name}` : undefined;
  return `a hook may use members of ${name} and may not hand it on`;
}

/**
 * `Math.max(…)`, `new Map(…)`, `Error(…)`, `x instanceof Map` or `class extends Error`.
 * @param {ts.Identifier} node
 */
function isUsedInPlace(node) {
  const { parent } = node;
  if (ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) return parent.expression === node;
  if (ts.isCallExpression(parent) || ts.isNewExpression(parent)) return parent.expression === node;
  return ts.isExpressionWithTypeArguments(parent) || (ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.InstanceOfKeyword && parent.right === node);
}

/**
 * Whether a member of the global is given another value.
 * @param {ts.Identifier} node
 */
function isWritten(node) {
  /** @type {ts.Node} */
  let place = node;
  while (ts.isPropertyAccessExpression(place.parent) || ts.isElementAccessExpression(place.parent) || unwrap(place.parent) !== place.parent) place = place.parent;
  const { parent } = place;
  if (ts.isBinaryExpression(parent)) return parent.left === place && parent.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && parent.operatorToken.kind <= ts.SyntaxKind.LastAssignment;
  return ts.isDeleteExpression(parent) || ((ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent)) && (parent.operator === ts.SyntaxKind.PlusPlusToken || parent.operator === ts.SyntaxKind.MinusMinusToken));
}

/**
 * A name that is only known when the code runs could be any of those above.
 * @param {ts.Expression} key
 * @returns {string | undefined}
 */
function keyProblem(key) {
  const name = isText(key) ? literalText(key) : undefined;
  if (name !== undefined || ts.isNumericLiteral(key)) return undefined;
  return 'a hook may not reach a member by a name it computes; read Object.entries';
}

/**
 * @param {ts.ImportDeclaration | ts.ExportDeclaration} node
 * @returns {string | undefined}
 */
function moduleProblem(node) {
  const { moduleSpecifier } = node;
  if (!moduleSpecifier || !ts.isStringLiteralLike(moduleSpecifier) || !PACKAGES.test(moduleSpecifier.text)) return undefined;
  if (ts.isExportDeclaration(node)) return node.isTypeOnly ? undefined : 'a hook may not pass on what a package exports';
  const clause = node.importClause;
  if (!clause || clause.isTypeOnly) return undefined;
  const { namedBindings } = clause;
  if (clause.name || !namedBindings || !ts.isNamedImports(namedBindings)) return 'a hook imports from a package by name only';
  const other = namedBindings.elements.find((element) => !element.isTypeOnly && !IMPORTS.has((element.propertyName ?? element.name).text));
  return other && `a hook may not use ${(other.propertyName ?? other.name).text}; of the packages it may use types and ${[...IMPORTS].join(', ')}`;
}
