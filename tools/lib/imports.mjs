import ts from 'typescript';

/** @typedef {{ specifier: string, line: number }} ModuleReference */
/** @typedef {{ name: string, from: string, line: number }} Construction */

/** Calls that name a module in their first argument. Indirect loaders are found by hidden-access.mjs. */
const LOADERS = new Set(['require', 'require.resolve', 'import.meta.resolve']);

/**
 * @param {string} path
 * @param {string} text
 */
export function parse(path, text) {
  return ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
}

/**
 * @param {ts.SourceFile} source
 * @param {ts.Node} node
 */
export function lineOf(source, node) {
  return source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
}

/**
 * Every module a file names with a string literal: static, type-only and dynamic imports, re-exports, require,
 * triple-slash references and, in JavaScript files, JSDoc imports.
 * @param {ts.SourceFile} source
 * @returns {ModuleReference[]}
 */
export function moduleReferences(source) {
  const found = tripleSlashReferences(source);
  const isJavaScript = /\.[cm]?jsx?$/.test(source.fileName);
  /** @param {ts.Node} node */
  const visit = (node) => {
    const specifier = specifierOf(node);
    if (specifier && ts.isStringLiteralLike(specifier)) {
      found.push({ specifier: specifier.text, line: lineOf(source, specifier) });
    }
    if (isJavaScript) jsDocOf(node).forEach(visit);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/**
 * Lines of dynamic imports and requires whose module is not a string literal.
 * @param {ts.SourceFile} source
 * @returns {number[]}
 */
export function openImports(source) {
  /** @type {number[]} */
  const found = [];
  /** @param {ts.Node} node */
  const visit = (node) => {
    if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || LOADERS.has(node.expression.getText(source)))) {
      const [name] = node.arguments;
      if (!name || !ts.isStringLiteralLike(name)) found.push(lineOf(source, node));
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/**
 * JSDoc comments attached to a node, which forEachChild does not visit.
 * @param {ts.Node} node
 * @returns {readonly ts.Node[]}
 */
function jsDocOf(node) {
  return 'jsDoc' in node && Array.isArray(node.jsDoc) ? node.jsDoc : [];
}

/**
 * @param {ts.SourceFile} source
 * @returns {ModuleReference[]}
 */
function tripleSlashReferences(source) {
  /** @param {number} position */
  const lineAt = (position) => source.getLineAndCharacterOfPosition(position).line + 1;
  const paths = source.referencedFiles.map(({ fileName, pos }) => {
    const path = fileName.replaceAll('\\', '/');
    return { specifier: /^(\.{0,2}\/|[a-z]:)/i.test(path) ? path : `./${path}`, line: lineAt(pos) };
  });
  const types = source.typeReferenceDirectives.map(({ fileName, pos }) => ({ specifier: fileName, line: lineAt(pos) }));
  return [...paths, ...types];
}

/**
 * @param {ts.Node} node
 * @returns {ts.Node | undefined}
 */
function specifierOf(node) {
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node) || ts.isJSDocImportTag(node)) return node.moduleSpecifier;
  if (ts.isExternalModuleReference(node)) return node.expression;
  if (ts.isImportTypeNode(node)) return ts.isLiteralTypeNode(node.argument) ? node.argument.literal : undefined;
  if (!ts.isCallExpression(node)) return undefined;
  const isLoader = node.expression.kind === ts.SyntaxKind.ImportKeyword || LOADERS.has(node.expression.getText());
  return isLoader ? node.arguments[0] : undefined;
}

/**
 * Every `new X()` or `new ns.X()` where X was statically imported, with X's exported name.
 * @param {ts.SourceFile} source
 * @returns {Construction[]}
 */
export function importedConstructions(source) {
  const { names, namespaces } = importBindings(source);
  /** @type {Construction[]} */
  const found = [];
  /** @param {ts.Node} node */
  const visit = (node) => {
    if (ts.isNewExpression(node)) {
      const target = node.expression;
      const line = lineOf(source, node);
      if (ts.isIdentifier(target)) {
        const binding = names.get(target.text);
        if (binding) found.push({ ...binding, line });
      } else if (ts.isPropertyAccessExpression(target)) {
        const from = namespaces.get(target.expression.getText(source));
        if (from) found.push({ name: target.name.text, from, line });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/** @param {ts.SourceFile} source */
function importBindings(source) {
  /** @type {Map<string, { name: string, from: string }>} */
  const names = new Map();
  /** @type {Map<string, string>} */
  const namespaces = new Map();
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
    const from = statement.moduleSpecifier.text;
    const bindings = statement.importClause?.namedBindings;
    if (!bindings) continue;
    if (ts.isNamespaceImport(bindings)) {
      namespaces.set(bindings.name.text, from);
      continue;
    }
    for (const element of bindings.elements) {
      names.set(element.name.text, { name: (element.propertyName ?? element.name).text, from });
    }
  }
  return { names, namespaces };
}
