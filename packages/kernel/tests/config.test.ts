import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PlatformError, configFromEnv, loadConfig, parseSecretRef } from '../src/index.js';

interface Issue {
  path: string;
  message: string;
}

function issuesOf(input: unknown): Issue[] {
  try {
    loadConfig(input);
  } catch (error) {
    if (error instanceof PlatformError && error.code === 'validation_failed') {
      return (error.details?.['issues'] ?? []) as Issue[];
    }
    throw error;
  }
  return [];
}

const pathsOf = (input: unknown): string[] => issuesOf(input).map((issue) => issue.path);

test('with no input the defaults are a valid offline configuration', () => {
  const config = loadConfig({});
  assert.equal(config.role, 'all');
  assert.equal(config.store.kind, 'memory');
  assert.equal(config.model.provider, 'mock');
  assert.equal(config.telemetry.exporter, 'none');
  assert.equal(config.server.port, 8080);
  assert.deepEqual(config.secrets.schemes, ['env', 'file']);
  assert.equal(config.store.urlRef, undefined);
  assert.equal(config.model.endpoint, undefined);
  assert.ok(Object.isFrozen(config) && Object.isFrozen(config.limits));
  assert.deepEqual(loadConfig(configFromEnv({})), config);
});

test('an unknown key is rejected at the top level, with its path', () => {
  assert.deepEqual(pathsOf({ rol: 'edge' }), ['rol']);
});

test('an unknown key is rejected at every nesting level, with its path', () => {
  assert.deepEqual(pathsOf({ server: { prot: 1 } }), ['server.prot']);
  assert.deepEqual(pathsOf({ store: { kind: 'memory', pool: { size: 3 } } }), ['store.pool']);
  assert.deepEqual(pathsOf({ limits: { maxToolSteps: 3, extra: true }, telemetry: { nope: 1 } }).sort(), [
    'limits.extra',
    'telemetry.nope',
  ]);
});

test('wrong types and out-of-range values are rejected', () => {
  assert.deepEqual(pathsOf({ server: { port: '8080' } }), ['server.port']);
  assert.deepEqual(pathsOf({ server: { port: 70000 } }), ['server.port']);
  assert.deepEqual(pathsOf({ server: { port: 80.5 } }), ['server.port']);
  assert.deepEqual(pathsOf({ role: 'leader' }), ['role']);
  assert.deepEqual(pathsOf({ store: 'memory' }), ['store']);
  assert.deepEqual(pathsOf({ secrets: { schemes: 'env' } }), ['secrets.schemes']);
  assert.deepEqual(pathsOf({ secrets: { schemes: ['env', 7] } }), ['secrets.schemes[1]']);
  assert.deepEqual(pathsOf({ telemetry: { sampleRatio: 2 } }), ['telemetry.sampleRatio']);
  assert.deepEqual(pathsOf({ model: { provider: 'Not A Slug' } }), ['model.provider']);
  assert.deepEqual(pathsOf(null), ['']);
  assert.deepEqual(pathsOf([]), ['']);
});

test('every problem is reported, not only the first', () => {
  assert.deepEqual(pathsOf({ role: 1, server: { port: -1 }, zzz: true }).sort(), ['role', 'server.port', 'zzz']);
});

test('a secret value is rejected where a reference is required', () => {
  const url = 'postgres://app:hunter2@db.internal:5432/app';
  const issues = issuesOf({ store: { kind: 'postgres', urlRef: url } });
  assert.deepEqual(issues.map((issue) => issue.path), ['store.urlRef']);
  assert.doesNotMatch(JSON.stringify(issues), /hunter2/);
  assert.deepEqual(pathsOf({ model: { credentialRef: 'sk-live-abcdef0123456789' } }), ['model.credentialRef']);
  assert.deepEqual(pathsOf({ trust: { signingKeyRef: 'vault:kv/signing' } }), ['trust.signingKeyRef']);
  const allowed = loadConfig({ secrets: { schemes: ['env', 'vault'] }, trust: { signingKeyRef: 'vault:kv/signing' } });
  assert.equal(allowed.trust.signingKeyRef, 'vault:kv/signing');
});

test('secret references are parsed strictly', () => {
  assert.deepEqual(parseSecretRef('env:DATABASE_URL'), { ref: 'env:DATABASE_URL', scheme: 'env', locator: 'DATABASE_URL' });
  assert.equal(parseSecretRef('file:/run/secrets/db').scheme, 'file');
  for (const bad of ['', 'env:', 'DATABASE_URL', 'https://example.test/x', 'env:A B', 'ENV:X', 'vault:kv/x', 5]) {
    assert.throws(() => parseSecretRef(bad as string), (error) => error instanceof PlatformError && error.code === 'validation_failed', String(bad));
  }
  assert.equal(parseSecretRef('vault:kv/x', ['vault']).locator, 'kv/x');
});

test('settings that depend on each other are checked', () => {
  assert.deepEqual(pathsOf({ store: { kind: 'postgres' } }), ['store.urlRef']);
  assert.deepEqual(pathsOf({ store: { kind: 'sqlite' } }), ['store.path']);
  assert.deepEqual(pathsOf({ telemetry: { exporter: 'otlp' } }), ['telemetry.endpoint']);
  assert.equal(loadConfig({ store: { kind: 'postgres', urlRef: 'env:DATABASE_URL' } }).store.urlRef, 'env:DATABASE_URL');
});

test('the environment mapping is pure and typed', () => {
  const env = {
    ROLE: 'worker',
    PORT: '9090',
    STORE: 'sqlite',
    STORE_PATH: './data/dev.sqlite',
    MODEL_PROVIDER: 'mock',
    SECRET_SCHEMES: 'env, file',
    TELEMETRY_SAMPLE_RATIO: '0.25',
    LIMIT_MAX_TOOL_STEPS: '4',
    PATH: '/usr/bin',
    UNRELATED: 'ignored',
  };
  const before = JSON.stringify(env);
  const config = loadConfig(configFromEnv(env));
  assert.equal(JSON.stringify(env), before);
  assert.equal(config.role, 'worker');
  assert.equal(config.server.port, 9090);
  assert.deepEqual(config.store, { kind: 'sqlite', path: './data/dev.sqlite', poolSize: 10 });
  assert.equal(config.telemetry.sampleRatio, 0.25);
  assert.equal(config.limits.maxToolSteps, 4);
  assert.deepEqual(config.secrets.schemes, ['env', 'file']);
});

test('a malformed environment value is rejected with the config path, not coerced', () => {
  assert.deepEqual(pathsOf(configFromEnv({ PORT: 'eighty' })), ['server.port']);
  assert.deepEqual(pathsOf(configFromEnv({ PORT: '' })), ['server.port']);
  assert.deepEqual(pathsOf(configFromEnv({ STORE: 'postgres', STORE_URL_REF: 'postgres://u:p@h/db' })), ['store.urlRef']);
  assert.deepEqual(pathsOf(configFromEnv({ ROLE: 'boss' })), ['role']);
});
