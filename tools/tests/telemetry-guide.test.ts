/** What the guide says of telemetry is what the platform has, and what the recipes for one machine say is accepted. */
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { TELEMETRY_METRICS, TELEMETRY_SPANS, configFromEnv, loadConfig } from '@ameen/kernel';
import { checkConfig } from '../../packages/server/src/preflight.js';
import { repoRoot } from '../lib/files.mjs';

const read = (path: string): string => readFileSync(join(repoRoot, path), 'utf8').replaceAll('\r\n', '\n');
const GUIDE = read('docs/guides/telemetry.md');

test('the guide has every metric and every span, and names no metric that is not there', () => {
  const rows = (from: string, to: string): string => GUIDE.slice(GUIDE.indexOf(from), GUIDE.indexOf(to));
  const metrics = [...rows('\n| Metric |', '**Logs**').matchAll(/^\| (.+?) \|/gm)].flatMap(([, cell = '']) => [...cell.matchAll(/`([^`]+)`/g)].map(([, name]) => name));
  assert.deepEqual(metrics.sort(), Object.keys(TELEMETRY_METRICS).sort());
  const spans = rows('\n| Span |', '**Metrics.**');
  for (const name of Object.keys(TELEMETRY_SPANS)) assert.ok(spans.includes(`\`${name}`), name);
});

test('the guide names the lines of the log about the export as the server writes them', () => {
  const directory = 'packages/server/src/telemetry';
  const code = readdirSync(join(repoRoot, directory)).map((name) => read(`${directory}/${name}`)).join('\n');
  const written = [...code.matchAll(/log\('\w+', '(telemetry\.[\w.]+)'/g)].map(([, name]) => name);
  assert.ok(written.length >= 3);
  const [, told = ''] = GUIDE.split('\n## When the collector is away\n');
  const named = [...(told.split('\n## ')[0] ?? '').matchAll(/`(telemetry\.[\w.]+)`/g)].map(([, name]) => name);
  assert.deepEqual([...new Set(named)].sort(), [...new Set(written)].sort());
});

test('a secret for a deployment that runs: the place is one the modules make, and no list leaves the key of the model out', () => {
  const guide = read('docs/guides/clouds.md');
  const places = [...guide.matchAll(/-target='(\w+)\.(\w+)\["([a-z-]+)"\]'/g)].map(([, type, name, key]) => [type, name, key]);
  assert.deepEqual(places, [['google_secret_manager_secret', 'this', 'collector-headers'], ['aws_secretsmanager_secret', 'this', 'collector-headers']]);
  for (const [cloud, type] of [['gcp', places[0]?.[0]], ['aws', places[1]?.[0]]] as const) assert.match(read(`deploy/terraform/${cloud}/secrets.tf`), new RegExp(`resource "${type ?? ''}" "this" \\{\\s+for_each\\s+= local\\.secrets`), cloud);
  const steps = /#### A secret for a deployment that runs[^]*?\n\*\*Restore/.exec(guide)?.[0] ?? '';
  const order = ['`key_vault_open_to` and `tofu apply`', 'more_secrets = [', 'az keyvault secret set', '`TELEMETRY_HEADERS_REF`'].map((words) => steps.indexOf(words));
  assert.ok(order.every((place, index) => place > (order[index - 1] ?? -1)), `Azure: the vault is open before the servers name the secret: ${order.join()}`);
  const lists = [...guide.matchAll(/more_secrets\s*=\s*\[([^\]]*)\]/g)].map(([, names = '']) => names);
  assert.ok(lists.length > 0 && lists.every((names) => names.includes('"model-key"')), lists.join('; '));
});

/** The least that production needs, beside what is tried. */
const PRODUCTION = { APP_ENV: 'production', STORE: 'sqlite', STORE_PATH: '/x.db', SIGNING_KEY_REF: 'file:signing-key', WRAPPING_KEY_REF: 'file:wrapping-key', SECRETS_DIR: '/run/secrets', PACKS_TRUSTED_KEYS: '/k.json', MODEL_PROVIDER: 'own', MODEL_ROUTES: '/r.json', TRUSTED_PROXIES: 'none', READER_SOCKET: '/s' };
const accepted = (told: Record<string, string>) => {
  const config = loadConfig(configFromEnv({ ...PRODUCTION, ...told }));
  checkConfig(config);
  return [config.telemetry.exporter, config.telemetry.endpoint, config.telemetry.headersRef];
};
const EXPECTED = ['otlp', 'https://collector.example', 'file:collector-headers'];

test('systemd: the lines to switch it on are accepted in production, and the credential is handed over as a file', () => {
  const lines = [...read('deploy/vm/ameen.env.example').matchAll(/^#(TELEMETRY_\w+)=(.+)$/gm)].map(([, name = '', value = '']) => [name, value] as const);
  assert.deepEqual(accepted(Object.fromEntries(lines)), EXPECTED);
  assert.match(read('deploy/vm/ameen.service'), /^LoadCredential=collector-headers:\/etc\/ameen\/secrets\/collector-headers$/m);
  assert.match(read('deploy/vm/install.sh'), /for name in [a-z -]*\bcollector-headers\b[a-z -]*; do echo none/, 'a unit does not start without a file it names');
});

test('Compose: the two more files say what is accepted in production, and only the second needs the secret', () => {
  const [collector, headers] = ['deploy/compose/compose.collector.yaml', 'deploy/compose/compose.collector-headers.yaml'].map(read) as [string, string];
  const said = [...`${collector}${headers}`.matchAll(/^ {6}(TELEMETRY_\w+): (.+)$/gm)].map(([, name = '', value = '']) => [name, value.replace(/^\$\{TELEMETRY_ENDPOINT:\?.*\}$/, 'https://collector.example').replace(/^\$\{\w+:-(.*)\}$/, '$1')] as const);
  assert.deepEqual(accepted(Object.fromEntries(said)), EXPECTED);
  assert.ok(!collector.includes('secrets:') && headers.includes('file: ./secrets/collector-headers'));
  assert.doesNotMatch(read('deploy/compose/compose.yaml'), /TELEMETRY|collector/);
});
