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
    MODEL_FIRST_START: 'adopt',
    SECRET_SCHEMES: 'env, file',
    TELEMETRY_SAMPLE_RATIO: '0.25',
    TELEMETRY_HEADERS_REF: 'env:COLLECTOR_HEADERS',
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
  assert.equal(config.model.firstStart, 'adopt');
  assert.equal(config.telemetry.sampleRatio, 0.25);
  assert.equal(config.telemetry.headersRef, 'env:COLLECTOR_HEADERS');
  assert.equal(config.limits.maxToolSteps, 4);
  assert.deepEqual(config.secrets.schemes, ['env', 'file']);
});

test('a malformed environment value is rejected with the config path, not coerced', () => {
  assert.deepEqual(pathsOf(configFromEnv({ PORT: 'eighty' })), ['server.port']);
  assert.deepEqual(pathsOf(configFromEnv({ PORT: '' })), ['server.port']);
  assert.deepEqual(pathsOf(configFromEnv({ STORE: 'postgres', STORE_URL_REF: 'postgres://u:p@h/db' })), ['store.urlRef']);
  assert.deepEqual(pathsOf(configFromEnv({ ROLE: 'boss' })), ['role']);
  assert.deepEqual(pathsOf(configFromEnv({ TELEMETRY_HEADERS_REF: 'authorization=Bearer hunter2' })), ['telemetry.headersRef'], 'the credential itself is no reference');
});

test('an endpoint cannot carry a credential or be something other than a URL', () => {
  const bad = [
    'https://host.example/v1?key=SECRET',
    'https://host.example/v1?',
    'https://host.example/v1#token=SECRET',
    'https://user:pw@host.example/v1',
    'https://user@host.example/v1',
    'https://%%%:99999999',
    'https://',
    'ftp://host.example/x',
    'file:///etc/passwd',
    'host.example/v1',
    'https://host.example/a b',
    '',
    7,
  ];
  for (const endpoint of bad) {
    assert.deepEqual(pathsOf({ model: { endpoint } }), ['model.endpoint'], String(endpoint));
    assert.deepEqual(pathsOf({ telemetry: { exporter: 'otlp', endpoint } }), ['telemetry.endpoint'], String(endpoint));
  }
  assert.doesNotMatch(JSON.stringify(issuesOf({ model: { endpoint: 'https://host.example/v1?key=SECRET' } })), /SECRET/);
  for (const endpoint of ['https://host.example', 'https://host.example:8443/v1/models', 'http://localhost:4318', 'http://[::1]:4318/v1/traces']) {
    assert.equal(loadConfig({ model: { endpoint } }).model.endpoint, endpoint);
    assert.equal(loadConfig({ telemetry: { exporter: 'otlp', endpoint } }).telemetry.endpoint, endpoint);
  }
});

test('production refuses to boot without a signing key reference', () => {
  assert.deepEqual(pathsOf({ environment: 'production' }), ['trust.signingKeyRef']);
  assert.deepEqual(pathsOf(configFromEnv({ APP_ENV: 'production' })), ['trust.signingKeyRef']);
  const config = loadConfig(configFromEnv({ APP_ENV: 'production', SIGNING_KEY_REF: 'file:/run/secrets/signing-keys' }));
  assert.equal(config.trust.signingKeyRef, 'file:/run/secrets/signing-keys');
  for (const environment of ['development', 'test']) assert.equal(loadConfig({ environment }).trust.signingKeyRef, undefined);
});

test('the keys that packs are trusted by are named by a path, and by nothing by default', () => {
  assert.deepEqual(loadConfig({}).packs, { directory: './packs' });
  assert.equal(loadConfig(configFromEnv({ PACKS_TRUSTED_KEYS: '/etc/ameen/pack-keys.json' })).packs.trustedKeysPath, '/etc/ameen/pack-keys.json');
  assert.deepEqual(pathsOf({ packs: { trustedKeysPath: '' } }), ['packs.trustedKeysPath']);
});

test('only plain objects are read as configuration, at every level', () => {
  class Settings {
    port = 9090;
  }
  const inherited = Object.create({ role: 'edge' }) as Record<string, unknown>;
  assert.deepEqual(pathsOf(new Map([['role', 'edge']])), ['']);
  assert.deepEqual(pathsOf(new Date(0)), ['']);
  assert.deepEqual(pathsOf(inherited), ['']);
  assert.deepEqual(pathsOf(new Settings()), ['']);
  assert.deepEqual(pathsOf({ server: new Settings() }), ['server']);
  assert.deepEqual(pathsOf({ server: new Map([['port', 9090]]) }), ['server']);
  assert.deepEqual(pathsOf({ limits: Object.create({ maxToolSteps: 50 }) }), ['limits']);
  assert.deepEqual(pathsOf({ store: [] }), ['store']);
  assert.equal(loadConfig(Object.assign(Object.create(null), { role: 'edge' })).role, 'edge');
  assert.equal(loadConfig(JSON.parse('{"server":{"port":9090}}')).server.port, 9090);
});

test('the settings of the server: proxies, widget, routes and secrets are read from the environment and checked', () => {
  const config = loadConfig(configFromEnv({ TRUSTED_PROXIES: '10.0.0.0/8, ::1', MODEL_ROUTES: './routes.json', SETTINGS_PATH: './settings.json', READER_SOCKET: './reader.sock', SECRETS_DIR: './secrets' }));
  assert.deepEqual(config.server.trustedProxies, ['10.0.0.0/8', '::1']);
  assert.deepEqual([config.model.routesPath, config.server.settingsPath, config.server.readerSocket, config.secrets.directory], ['./routes.json', './settings.json', './reader.sock', './secrets']);
  for (const nowhere of ['', ' ']) assert.deepEqual(pathsOf(configFromEnv({ READER_SOCKET: nowhere })), ['server.readerSocket'], 'an empty name is no place to read');
  assert.deepEqual([loadConfig({}).server.readWithoutWalls, loadConfig(configFromEnv({ READ_WITHOUT_WALLS: 'accept' })).server.readWithoutWalls, pathsOf(configFromEnv({ READ_WITHOUT_WALLS: 'yes' }))], ['refuse', 'accept', ['server.readWithoutWalls']]);
  const defaults = loadConfig({});
  assert.deepEqual([defaults.server.trustedProxies, defaults.server.widgetDirectory], [[], './apps/widget/dist'], 'no proxy is trusted unless it is named');
  assert.deepEqual(pathsOf({ server: { trustedProxies: ['*'] } }), ['server.trustedProxies[0]']);
  assert.deepEqual(loadConfig(configFromEnv({ TRUSTED_PROXIES: 'none' })).server.trustedProxies, ['none']);
});

test('whether a proxy is believed about the host is read from the environment and checked', () => {
  assert.deepEqual([loadConfig({}).server.forwardedHost, loadConfig(configFromEnv({ FORWARDED_HOST: 'ignore' })).server.forwardedHost], ['believe', 'ignore']);
  assert.deepEqual(pathsOf(configFromEnv({ FORWARDED_HOST: 'no' })), ['server.forwardedHost']);
});

test('how long an idle connection is kept is read from the environment and checked', () => {
  assert.equal(loadConfig(configFromEnv({ KEEP_ALIVE_MS: '245000' })).server.keepAliveMs, 245_000);
  assert.equal(loadConfig({}).server.keepAliveMs, 5000);
  assert.deepEqual(pathsOf({ server: { keepAliveMs: 0 } }), ['server.keepAliveMs']);
});

test('the deadline of a start and the requests a node works on at once are read from the environment and checked', () => {
  const config = loadConfig(configFromEnv({ START_TIMEOUT_MS: '5000', LIMIT_REQUESTS_IN_FLIGHT: '40', LIMIT_TENANT_REQUESTS_IN_FLIGHT: '10' }));
  assert.deepEqual([config.server.startTimeoutMs, config.limits.requestsInFlight, config.limits.tenantRequestsInFlight], [5000, 40, 10]);
  const defaults = loadConfig({});
  assert.deepEqual([defaults.server.startTimeoutMs, defaults.limits.requestsInFlight, defaults.limits.tenantRequestsInFlight], [120_000, 1000, 250]);
  assert.deepEqual(pathsOf({ server: { startTimeoutMs: 0 }, limits: { tenantRequestsInFlight: 0 } }), ['server.startTimeoutMs', 'limits.tenantRequestsInFlight']);
});
