/**
 * Finds ways to reach a module without naming it in an import: the global Web Crypto object, and
 * loaders such as createRequire. Names are resolved with the TypeScript checker, so a local called
 * `crypto` is told apart from the global.
 */
import ts from 'typescript';
import { lineOf } from './imports.mjs';

/** @typedef {{ kind: 'crypto' | 'loader', name: string, line: number }} HiddenAccess */
/** @typedef {(node: ts.Node) => boolean} IsGlobal whether an identifier refers to something the file does not declare */
/** @typedef {{ key: string, object: ts.Node | undefined }} MemberAccess */

const GLOBAL_OBJECTS = new Set(['globalThis', 'global', 'self', 'window']);
const LOADER_NAMES = new Set(['createRequire', 'getBuiltinModule']);

/**
 * @param {ts.SourceFile} source
 * @returns {HiddenAccess[]}
 */
export function hiddenAccesses(source) {
  const isGlobal = globalResolver(source);
  /** @type {Map<string, HiddenAccess>} */
  const found = new Map();
  /** @param {ts.Node} node */
  const visit = (node) => {
    const access = ts.isIdentifier(node) ? identifierAccess(node, isGlobal) : memberAccess(node, isGlobal);
    if (access) {
      const line = lineOf(source, node);
      found.set(`${line}:${access.name}`, { ...access, line });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return [...found.values()];
}

/**
 * @param {ts.Identifier} node
 * @param {IsGlobal} isGlobal
 * @returns {Omit<HiddenAccess, 'line'> | undefined}
 */
function identifierAccess(node, isGlobal) {
  const name = node.text;
  if (LOADER_NAMES.has(name)) return { kind: 'loader', name };
  if (name !== 'crypto' && name !== 'require') return undefined;
  if (!isValueReference(node) || !isGlobal(node)) return undefined;
  if (name === 'crypto') return { kind: 'crypto', name };
  return isPlainRequire(node) ? undefined : { kind: 'loader', name };
}

/**
 * `require(...)` and `require.resolve(...)`, whose argument the import check reads.
 * @param {ts.Identifier} node
 */
function isPlainRequire(node) {
  const { parent } = node;
  const callee = ts.isPropertyAccessExpression(parent) && parent.name.text === 'resolve' ? parent : node;
  return ts.isCallExpression(callee.parent) && callee.parent.expression === callee;
}

/**
 * @param {ts.Node} node
 * @param {IsGlobal} isGlobal
 * @returns {Omit<HiddenAccess, 'line'> | undefined}
 */
function memberAccess(node, isGlobal) {
  const access = readMember(node);
  if (!access) return undefined;
  const { key, object } = access;
  if (LOADER_NAMES.has(key)) return { kind: 'loader', name: key };
  if (!object) return undefined;
  if (key === 'crypto' && isGlobalObject(object, isGlobal)) return { kind: 'crypto', name: key };
  const target = unwrap(object);
  const isModuleRequire = key === 'require' && ts.isIdentifier(target) && target.text === 'module';
  return isModuleRequire ? { kind: 'loader', name: 'module.require' } : undefined;
}

/**
 * The property that a node reads: `o.key`, `o['key']`, `const { key } = o` or `({ key: x } = o)`.
 * @param {ts.Node} node
 * @returns {MemberAccess | undefined}
 */
function readMember(node) {
  if (ts.isPropertyAccessExpression(node)) return { key: node.name.text, object: node.expression };
  if (ts.isElementAccessExpression(node)) {
    const key = literalText(node.argumentExpression);
    return key === undefined ? undefined : { key, object: node.expression };
  }
  if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)) {
    const key = literalText(node.propertyName ?? node.name);
    return key === undefined ? undefined : { key, object: node.parent.parent.initializer };
  }
  if (ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) {
    const key = literalText(node.name);
    const object = assignedFrom(node.parent);
    return key === undefined || !object ? undefined : { key, object };
  }
  return undefined;
}

/**
 * The right-hand side when an object literal is the target of a destructuring assignment.
 * @param {ts.ObjectLiteralExpression} literal
 */
function assignedFrom(literal) {
  const { parent } = literal;
  const isTarget =
    ts.isBinaryExpression(parent) && parent.left === literal && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken;
  return isTarget ? parent.right : undefined;
}

/**
 * @param {ts.Node} node an identifier, a string literal or a computed name holding one
 * @returns {string | undefined}
 */
export function literalText(node) {
  const inner = ts.isComputedPropertyName(node) ? node.expression : node;
  if (ts.isStringLiteralLike(inner)) return inner.text;
  return ts.isIdentifier(node) ? node.text : undefined;
}

/**
 * Removes parentheses, casts and non-null assertions.
 * @param {ts.Node} node
 * @returns {ts.Node}
 */
export function unwrap(node) {
  const isWrapper =
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isTypeAssertionExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isNonNullExpression(node);
  return isWrapper ? unwrap(node.expression) : node;
}

/**
 * @param {ts.Node} node
 * @param {IsGlobal} isGlobal
 */
function isGlobalObject(node, isGlobal) {
  const target = unwrap(node);
  return ts.isIdentifier(target) && GLOBAL_OBJECTS.has(target.text) && isGlobal(target);
}

/**
 * False where an identifier only names something: a declaration, a property, a label or a type.
 * @param {ts.Identifier} node
 */
export function isValueReference(node) {
  const { parent } = node;
  if (ts.isShorthandPropertyAssignment(parent)) return true;
  if (ts.isExportSpecifier(parent)) {
    return !parent.parent.parent.moduleSpecifier && (parent.propertyName ?? parent.name) === node;
  }
  if (ts.isQualifiedName(parent) || ts.isTypeQueryNode(parent) || ts.isTypeReferenceNode(parent)) return false;
  const roles = ['name', 'propertyName', 'label'];
  return !roles.some((role) => /** @type {Record<string, unknown>} */ (/** @type {unknown} */ (parent))[role] === node);
}

/**
 * Resolves names within one file, with no libraries loaded: what stays unresolved is a global.
 * @param {ts.SourceFile} source
 * @returns {IsGlobal}
 */
export function globalResolver(source) {
  /** @type {ts.TypeChecker | undefined} */
  let checker;
  return (node) => {
    checker ??= checkerFor(source);
    const declarations = symbolOf(checker, node)?.declarations ?? [];
    return declarations.every(isAmbient);
  };
}

/** @param {ts.SourceFile} source */
function checkerFor(source) {
  /** @type {ts.CompilerHost} */
  const host = {
    getSourceFile: (name) => (name === source.fileName ? source : undefined),
    getDefaultLibFileName: () => 'lib.d.ts',
    writeFile: () => {},
    getCurrentDirectory: () => '',
    getCanonicalFileName: (name) => name,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => '\n',
    fileExists: (name) => name === source.fileName,
    readFile: () => undefined,
  };
  const options = { noLib: true, noResolve: true, allowJs: true, types: [] };
  return ts.createProgram([source.fileName], options, host).getTypeChecker();
}

/**
 * @param {ts.TypeChecker} checker
 * @param {ts.Node} node
 */
function symbolOf(checker, node) {
  const { parent } = node;
  if (ts.isShorthandPropertyAssignment(parent)) return checker.getShorthandAssignmentValueSymbol(parent);
  if (ts.isExportSpecifier(parent)) return checker.getExportSpecifierLocalTargetSymbol(parent);
  return checker.getSymbolAtLocation(node);
}

/**
 * `declare const crypto` describes the global; it does not replace it.
 * @param {ts.Node} declaration
 */
function isAmbient(declaration) {
  for (let node = declaration; node; node = node.parent) {
    if (ts.isSourceFile(node)) return node.isDeclarationFile;
    const modifiers = ts.canHaveModifiers(node) ? ts.getModifiers(node) : undefined;
    if (modifiers?.some(({ kind }) => kind === ts.SyntaxKind.DeclareKeyword)) return true;
  }
  return false;
}
