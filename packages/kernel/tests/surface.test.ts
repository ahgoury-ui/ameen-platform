import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import * as kernel from '../src/index.js';

const SOURCE = join(import.meta.dirname, '..', 'src');

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    return entry.isDirectory() ? sourceFiles(path) : [path];
  });
}

test('the runtime surface of the package is exactly this', () => {
  assert.deepEqual(Object.keys(kernel).sort(), [
    'AEAD_ALGORITHMS',
    'AUTH_LEVELS',
    'AUTONOMY_LEVELS',
    'BASE_DATA_CLASSIFICATIONS',
    'COMPOSITE_SIGNATURE',
    'DEFAULT_SECRET_SCHEMES',
    'ErrorCodes',
    'HASH_ALGORITHMS',
    'JOSE_ALGORITHMS',
    'KDF_ALGORITHMS',
    'KEM_ALGORITHMS', 'LINE_PREFIX',
    'MAC_ALGORITHMS',
    'MODEL_TASK_CLASSES',
    'POLICY_EFFECTS',
    'PlatformError',
    'PlatformScope',
    'PrivateKey',
    'PublicKey',
    'RISK_TIERS',
    'SIGNATURE_ALGORITHMS',
    'SecretKey',
    'SecretValue',
    'TELEMETRY_ATTRIBUTES',
    'TELEMETRY_METRICS',
    'TELEMETRY_SPANS',
    'TenantScope',
    'VERIFY_ONLY_ALGORITHMS',
    'assertPlatformScope',
    'autonomyAllows',
    'autonomyCeiling',
    'autonomyRank',
    'bindTenantContext',
    'bindTenantIterable',
    'canonicalJson',
    'configFromEnv',
    'createCryptoRegistry',
    'createIdGenerator',
    'createLocalKeyService',
    'createLocalSigningService',
    'createManualClock',
    'createPersonIndex',
    'cryptoRegistry',
    'currentTenant',
    'currentTenantContext',
    'currentTenantScope', 'errorTypeOf', 'fitsResultSchema',
    'isLineId', 'isPlatformError',
    'isRegionAllowed',
    'isSecretRef',
    'isTenantId',
    'isTrialId',
    'isoTimestamp',
    'keepKey',
    'lettersOf', 'lineId', 'loadConfig',
    'mayInvoke',
    'memoryKeyVault',
    'nameOfSession',
    'parseRegionTag',
    'parseSecretRef',
    'parseTenantId',
    'personKey',
    'platformScope',
    'postgresPasswordVerifier',
    'publicMessageFor', 'resultSchemaProblem', 'safeTelemetry',
    'sessionName',
    'systemClock',
    'takeKey',
    'telemetryValue',
    'tenantIdOf',
    'tenantScope',
    'toPlatformError',
    'tryCurrentTenantContext',
    'withTenant',
  ]);
});

test('scopes and keys cannot be minted through the public surface', () => {
  const exported = kernel as Record<string, unknown>;
  for (const name of ['mintTenantScope', 'mintPlatformScope', 'keyMaterial', 'makeSecretKey']) {
    assert.equal(exported[name], undefined, name);
  }
  for (const Class of [kernel.TenantScope, kernel.PlatformScope, kernel.SecretKey, kernel.PrivateKey, kernel.PublicKey]) {
    assert.throws(() => new (Class as unknown as new (...args: unknown[]) => unknown)('demo-shop', 'k', 'x'), kernel.PlatformError, Class.name);
    assert.deepEqual(Object.getOwnPropertyNames(Class).filter((name) => typeof (Class as unknown as Record<string, unknown>)[name] === 'function' && name !== 'is'), []);
  }
});

test('the kernel does no I/O: it imports only node:crypto (in crypto/) and node:async_hooks, and never reads the environment', () => {
  const files = sourceFiles(SOURCE).filter((path) => path.endsWith('.ts'));
  assert.ok(files.length > 30);
  for (const path of files) {
    const text = readFileSync(path, 'utf8');
    const relative = path.slice(SOURCE.length + 1).replaceAll('\\', '/');
    const imports = [...text.matchAll(/from\s+'([^']+)'/g)].map((match) => match[1] as string).filter((name) => !name.startsWith('.'));
    for (const name of imports) {
      const allowed = (name === 'node:crypto' && relative.startsWith('crypto/')) || (name === 'node:async_hooks' && relative === 'tenant/context.ts');
      assert.ok(allowed, `${relative} imports ${name}`);
    }
    assert.doesNotMatch(text, /process\.env|(?<![.\w])fetch\(|console\.|(?<![.\w])import\(|(?<![.\w])require\(/, relative);
  }
});
