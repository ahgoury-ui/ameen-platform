import ts from 'typescript';

/** @typedef {{ specifier: string, line: number }} ModuleReference */
/** @typedef {{ name: string, from: string, line: number }} Construction */

/** Calls that load a module named by their first argument. */
const LOADERS = new Set(['require', 'require.resolve', 'process.getBuiltinModule', 'import.meta.resolve']);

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
 * Every module a file names with a string literal: static, type-only and dynamic imports, re-exports, require.
 * @param {ts.SourceFile} source
 * @returns {ModuleReference[]}
 */
export function moduleReferences(source) {
  /** @type {ModuleReference[]} */
  const found = [];
  /** @param {ts.Node} node */
  const visit = (node) => {
    const specifier = specifierOf(node);
    if (specifier && ts.isStringLiteralLike(specifier)) {
      found.push({ specifier: specifier.text, line: lineOf(source, specifier) });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/**
 * @param {ts.Node} node
 * @returns {ts.Node | undefined}
 */
function specifierOf(node) {
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return node.moduleSpecifier;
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
