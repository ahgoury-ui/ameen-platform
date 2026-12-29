import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import ts from 'typescript';

/**
 * Rule 8, checked mechanically: every method of every interface under src/ports takes a scope as
 * its first parameter. A new method or a new port file is covered without touching this test; a
 * method that has no scope must be listed here with its reason, and a stale entry fails.
 */
const WITHOUT_SCOPE: Readonly<Record<string, string>> = {
  'IdentityPort.resolveTenant': 'runs before the tenant is known; it is what produces the tenant',
  'SigningServicePort.keys': 'the signing keys are the platform\'s, one set for every ledger; it stores and reads nothing of a tenant',
  'SigningServicePort.sign': 'signs bytes that already name their ledger; the keys are the platform\'s, and nothing of a tenant is stored or read',
  'TelemetryPort.span': 'process-wide; the implementation tags the tenant from the tenant context',
  'TelemetryPort.start': 'process-wide; the implementation tags the tenant from the tenant context',
  'TelemetryPort.counter': 'process-wide; the implementation tags the tenant from the tenant context',
  'TelemetryPort.histogram': 'process-wide; the implementation tags the tenant from the tenant context',
  'TelemetryPort.gauge': 'process-wide; the implementation tags the tenant from the tenant context',
  'TelemetryPort.log': 'process-wide; the implementation tags the tenant from the tenant context',
  'TelemetrySpan.setAttributes': 'a handle to one span, already inside a flow',
  'TelemetrySpan.recordError': 'a handle to one span, already inside a flow',
  'TelemetrySpan.end': 'a handle to one span, already inside a flow',
};
const SCOPES = new Set(['TenantScope', 'PlatformScope', 'TenantScope | PlatformScope']);
const PORTS = join(import.meta.dirname, '..', 'src', 'ports');

interface Method {
  readonly name: string;
  readonly first: string | undefined;
  readonly returnsIterable: boolean;
}

function methodsOf(file: string): Method[] {
  const source = ts.createSourceFile(file, readFileSync(join(PORTS, file), 'utf8'), ts.ScriptTarget.Latest, true);
  const found: Method[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isInterfaceDeclaration(node)) {
      for (const member of node.members) {
        const signature = ts.isMethodSignature(member) ? member : ts.isPropertySignature(member) && member.type && ts.isFunctionTypeNode(member.type) ? member.type : undefined;
        if (!signature || !member.name) continue;
        found.push({
          name: `${node.name.text}.${member.name.getText(source)}`,
          first: signature.parameters[0]?.type?.getText(source),
          returnsIterable: /AsyncIterable|AsyncIterator|AsyncGenerator/.test(signature.type?.getText(source) ?? ''),
        });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

const methods = readdirSync(PORTS).filter((file) => file.endsWith('.ts')).flatMap(methodsOf);

test('every port method takes a tenant or platform scope first, or is listed with a reason', () => {
  assert.ok(methods.length >= 70, `found only ${methods.length} port methods`);
  const unscoped = methods.filter((method) => !SCOPES.has(method.first ?? '')).map((method) => method.name);
  assert.deepEqual(unscoped.sort(), Object.keys(WITHOUT_SCOPE).sort());
});

test('the port methods that return an async iterable are the ones the guide says must be bound', () => {
  const streaming = methods.filter((method) => method.returnsIterable).map((method) => method.name);
  assert.deepEqual(streaming.sort(), ['ModelPort.stream', 'TurnRunnerPort.stream']);
  const guide = readFileSync(join(import.meta.dirname, '..', '..', '..', 'docs', 'guides', 'kernel.md'), 'utf8');
  for (const name of streaming) assert.ok(guide.includes(`\`${name}\``), `docs/guides/kernel.md does not name ${name} as a bound stream`);
});
