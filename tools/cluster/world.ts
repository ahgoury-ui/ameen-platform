/**
 * What the release speaks with and does not bring along: a certificate authority, a model, the site
 * with its sign-in and its systems, the system of a shop, and the database with its secrets. The
 * first ones are served by this process, at an address the pods can reach.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cryptoRegistry } from '@ameen/kernel';
import { openDemoSite } from '../lib/demo-site.mjs';
import { startShop, type Shop } from '../tests/rolling-nodes.js';
import { answerOf } from '../tests/real-upstream.js';
import { ROOT } from '../tests/server-helpers.js';

export interface World {
  readonly folder: string;
  readonly ca: string;
  readonly site: Awaited<ReturnType<typeof openDemoSite>>;
  readonly shop: Shop;
  readonly model: { readonly port: number; asked(): number };
  /** The settings of the operator and the routes to the model, as the chart takes them. */
  readonly settings: object;
  readonly routes: object;
  close(): void;
}

/** An authority of this test alone, and a certificate for the address. The keys are gone with the folder. */
function certificates(folder: string, address: string): { readonly ca: string; readonly key: string; readonly cert: string } {
  writeFileSync(join(folder, 'names'), `subjectAltName=IP:${address},IP:127.0.0.1\nextendedKeyUsage=serverAuth\n`);
  const openssl = (...args: string[]): void => {
    const { status, stderr, error } = spawnSync('openssl', args, { cwd: folder, encoding: 'utf8' });
    assert.equal(status, 0, `openssl: ${stderr}${error ?? ''}`);
  };
  const key = ['-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes'];
  openssl('req', '-x509', ...key, '-keyout', 'ca.key', '-out', 'ca.crt', '-days', '2', '-subj', '/CN=ameen test authority');
  openssl('req', ...key, '-keyout', 'own.key', '-out', 'own.csr', '-subj', '/CN=ameen test');
  openssl('x509', '-req', '-in', 'own.csr', '-CA', 'ca.crt', '-CAkey', 'ca.key', '-CAcreateserial', '-days', '2', '-extfile', 'names', '-out', 'own.crt');
  const read = (name: string): string => readFileSync(join(folder, name), 'utf8');
  return { ca: read('ca.crt'), key: read('own.key'), cert: read('own.crt') };
}

/** A model that chooses by keywords, in the format most providers have. */
async function startModel(key: string, cert: string): Promise<World['model'] & { close(): void }> {
  let asked = 0;
  const server = createServer({ key, cert }, (request, response) => {
    let text = '';
    request.setEncoding('utf8').on('data', (part: string) => (text += part)).on('end', () => {
      asked += 1;
      const answer = answerOf({ url: request.url ?? '', headers: {}, body: JSON.parse(text) as Record<string, unknown> });
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(answer));
    });
  });
  await new Promise<void>((resolve) => void server.listen(0, '0.0.0.0', resolve));
  return { port: (server.address() as AddressInfo).port, asked: () => asked, close: () => (server.closeAllConnections(), void server.close()) };
}

/** `address`: where the pods find this machine. */
export async function openWorld(address: string): Promise<World> {
  const folder = mkdtempSync(join(tmpdir(), 'ameen-cluster-'));
  const { ca, key, cert } = certificates(folder, address);
  const outside = { host: address, key, cert };
  const [site, shop, model] = [await openDemoSite(0, outside), await startShop(outside), await startModel(key, cert)];
  const routes = JSON.parse(readFileSync(join(ROOT, 'deploy/compose/config/model-routes.example.json'), 'utf8')) as { providers: { own: { endpoint: string } } };
  routes.providers.own.endpoint = `https://${address}:${model.port}/v1`;
  return {
    folder, ca, site, shop, model, routes,
    settings: { ...site.settings, outbound: [...site.settings.outbound, { origin: shop.url, tenants: ['demo-clinic'] }], apiKeyPeppers: ['file:api-key-pepper'] },
    close: () => (shop.close(), model.close(), rmSync(folder, { recursive: true, force: true, maxRetries: 5 })),
  };
}

const random = (): string => Buffer.from(cryptoRegistry.randomBytes(32)).toString('base64url');

/** Of the database: new for each run. */
export function makeSecrets(host: string) {
  const [owner, service, backup] = [random(), random(), random()];
  const url = (role: string, password: string, at = host): string => `postgres://${role}:${password}@${at}/ameen`;
  return {
    postgres: { 'postgres-password': random(), 'owner-password': owner, 'service-password': service, 'backup-password': backup },
    /** The files the guide begins with. The other secrets are made by its commands. */
    files: { 'owner-url': url('ameen_owner', owner), 'service-url': url('ameen_service', service), 'backup-url': url('ameen_backup', backup), 'model-key': 'none' },
    /** The same database, for this machine. */
    serviceAt: (at: string): string => url('ameen_service', service, at),
  };
}
