/**
 * The outbound guard, handed forward by work package 05: resolve the host, check every address it
 * resolves to, pin one, follow no redirect, bound size and time. Private and plain destinations are
 * reachable only through an entry the operator gave when the guard was built.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createOutbound, isPublicAddress, type Pinned, type ResolvedAddress, type Transport, type TransportRequest } from '../src/index.js';

const PUBLIC = ['93.184.216.34', '8.8.8.8', '1.1.1.1', '172.15.255.255', '172.32.0.1', '100.63.255.255', '2606:4700:4700::1111', '2a00:1450:4001:81b::200e'];
const NOT_PUBLIC = [
  '10.0.0.1', '10.255.255.255', '172.16.0.1', '172.31.255.255', '192.168.0.1', '127.0.0.1', '127.255.255.254', '0.0.0.0', '169.254.169.254', '169.254.0.1', '100.64.0.1', '192.0.0.8', '192.0.2.1', '198.18.0.1', '198.51.100.7', '203.0.113.9', '224.0.0.1', '255.255.255.255', '240.0.0.1',
  '::', '::1', '::ffff:10.0.0.1', '::ffff:127.0.0.1', '::ffff:93.184.216.34', '::10.0.0.1', '64:ff9b::a00:1', 'fc00::1', 'fd12:3456::1', 'fe80::1', 'fec0::1', 'ff02::1', '2001:db8::1', '2002:a00:1::1', '2001::1', '100::1',
  'not-an-address', '', '1.2.3', '1.2.3.4.5', '01.2.3.4', '1.2.3.256', '::ffff:1.2.3', 'fe80::1%eth0',
];

test('only addresses of the public internet count as public', () => {
  for (const address of PUBLIC) assert.equal(isPublicAddress(address), true, address);
  for (const address of NOT_PUBLIC) assert.equal(isPublicAddress(address), false, address);
});

interface Rig {
  readonly sent: TransportRequest[];
  readonly resolved: string[];
  readonly guard: ReturnType<typeof createOutbound>;
}

function rig(hosts: Record<string, readonly ResolvedAddress[]>, more: Parameters<typeof createOutbound>[0] = {}, answer: Transport = async () => ({ status: 200, headers: {}, body: new Uint8Array(3) })): Rig {
  const sent: TransportRequest[] = [];
  const resolved: string[] = [];
  const never = (_ms: number, signal?: AbortSignal): Promise<void> => new Promise((resolve) => signal?.addEventListener('abort', () => resolve(), { once: true }));
  const guard = createOutbound({
    transport: async (request) => (sent.push(request), answer(request)),
    resolver: async (hostname) => {
      resolved.push(hostname);
      const found = hosts[hostname];
      if (!found) throw new Error('NXDOMAIN');
      return found;
    },
    wait: never,
    ...more,
  });
  return { sent, resolved, guard };
}

const HOSTS = {
  'api.partner.example': [{ address: '93.184.216.34', family: 4 }, { address: '2606:4700:4700::1111', family: 6 }],
  'inside.partner.example': [{ address: '10.1.2.3', family: 4 }],
  'mixed.partner.example': [{ address: '93.184.216.34', family: 4 }, { address: '192.168.7.7', family: 4 }],
  'mapped.partner.example': [{ address: '::ffff:169.254.169.254', family: 6 }],
  'odd.partner.example': [{ address: 'localhost', family: 4 }],
  'empty.partner.example': [],
} as const satisfies Record<string, readonly ResolvedAddress[]>;
const REQUEST = { method: 'GET', headers: { accept: 'application/json' }, maxResponseBytes: 1000, timeoutMs: 5000 } as const;

test('the host is resolved once, every address is checked, and the request goes to the pinned address', async () => {
  const { guard, sent, resolved } = rig(HOSTS);
  const pinned = await guard.check('demo-shop', 'https://api.partner.example/v1/orders?x=1');
  assert.deepEqual([pinned.address, pinned.family, pinned.hostname, pinned.port, pinned.scheme], ['93.184.216.34', 4, 'api.partner.example', 443, 'https']);
  assert.ok(Object.isFrozen(pinned));

  await guard.send(pinned, REQUEST);
  await guard.send(pinned, REQUEST);
  assert.deepEqual(resolved, ['api.partner.example'], 'sending does not look the name up again: a second answer cannot change where it goes');
  assert.deepEqual(sent.map((request) => [request.url, request.address, request.family]), [['https://api.partner.example/v1/orders?x=1', '93.184.216.34', 4], ['https://api.partner.example/v1/orders?x=1', '93.184.216.34', 4]]);
});

test('a name that resolves to an address inside, or to one inside among others, is refused', async () => {
  const { guard, sent } = rig(HOSTS);
  for (const host of ['inside', 'mixed', 'mapped']) await assert.rejects(guard.check('demo-shop', `https://${host}.partner.example/`), { code: 'forbidden' }, host);
  for (const host of ['odd', 'empty', 'unknown']) await assert.rejects(guard.check('demo-shop', `https://${host}.partner.example/`), { code: 'unavailable' }, host);
  assert.equal(sent.length, 0);
});

test('addresses written as numbers are read the way the URL standard reads them, and checked', async () => {
  const { guard, resolved } = rig(HOSTS);
  const refused = [
    'https://127.0.0.1/', 'https://2130706433/', 'https://0x7f.0.0.1/', 'https://127.1/', 'https://017700000001/', 'https://0/', 'https://10.0.0.1:8443/', 'https://169.254.169.254/latest/meta-data/',
    'https://[::1]/', 'https://[::ffff:7f00:1]/', 'https://[::ffff:10.0.0.1]/', 'https://[64:ff9b::a00:1]/', 'https://[2002:a00:1::]/', 'https://[fe80::1]/', 'https://[fd00::2]/', 'https://[::]/',
    'https://localhost/', 'https://localhost./', 'https://LOCALHOST/', 'https://db.internal/', 'https://printer.local/', 'https://intranet/', 'https://host.lan/',
  ];
  for (const url of refused) await assert.rejects(guard.check('demo-shop', url), { code: 'forbidden' }, url);
  assert.deepEqual(resolved, [], 'none of them needed a look-up to be refused');
  assert.equal((await guard.check('demo-shop', 'https://93.184.216.34/')).address, '93.184.216.34');
  assert.equal((await guard.check('demo-shop', 'https://[2606:4700:4700::1111]/')).address, '2606:4700:4700::1111');
});

test('only https, with no credentials in the address', async () => {
  const { guard } = rig(HOSTS);
  for (const url of ['http://api.partner.example/', 'ftp://api.partner.example/', 'file:///etc/passwd', 'gopher://api.partner.example/', 'https://user:pw@api.partner.example/', 'https://user@api.partner.example/', '//api.partner.example/', 'api.partner.example', '', `https://api.partner.example/${'a'.repeat(5000)}`]) {
    await assert.rejects(guard.check('demo-shop', url), { code: 'forbidden' }, url);
  }
  await assert.rejects(guard.check('demo-shop', 7 as never), { code: 'forbidden' });
});

test('a redirect is an answer that is refused, never a place to go', async () => {
  for (const status of [301, 302, 303, 307, 308]) {
    const { guard, sent } = rig(HOSTS, {}, async () => ({ status, headers: { location: 'http://169.254.169.254/latest/meta-data/' }, body: new Uint8Array(0) }));
    await assert.rejects(guard.send(await guard.check('demo-shop', 'https://api.partner.example/'), REQUEST), { code: 'unavailable' });
    assert.equal(sent.length, 1, 'one request, to the checked address; nothing followed');
  }
});

test('an answer over the size bound is refused, and the transport is told the bound', async () => {
  const { guard, sent } = rig(HOSTS, {}, async () => ({ status: 200, headers: {}, body: new Uint8Array(1001) }));
  await assert.rejects(guard.send(await guard.check('demo-shop', 'https://api.partner.example/'), REQUEST), { code: 'unavailable' });
  assert.equal(sent[0]?.maxResponseBytes, 1000);
});

test('a request that takes longer than its bound is aborted', async () => {
  let aborted = false;
  const hang: Transport = (request) => new Promise((_resolve, reject) => request.signal.addEventListener('abort', () => ((aborted = true), reject(new Error('closed')))));
  const fires = (ms: number): Promise<void> => (ms === 5000 ? Promise.resolve() : new Promise(() => undefined));
  const { guard } = rig(HOSTS, { wait: fires }, hang);
  await assert.rejects(guard.send(await guard.check('demo-shop', 'https://api.partner.example/'), REQUEST), { code: 'timeout' });
  assert.equal(aborted, true);

  // The caller's own signal stops it too.
  const stop = new AbortController();
  const other = rig(HOSTS, {}, hang);
  const sending = other.guard.send(await other.guard.check('demo-shop', 'https://api.partner.example/'), { ...REQUEST, signal: stop.signal });
  stop.abort();
  await assert.rejects(sending, { code: 'timeout' });

  // A request that was stopped before it began is not sent at all.
  const late = rig(HOSTS);
  await assert.rejects(late.guard.send(await late.guard.check('demo-shop', 'https://api.partner.example/'), { ...REQUEST, signal: stop.signal }), { code: 'timeout' });
  assert.equal(late.sent.length, 0);
});

test('what a transport throws is never passed on', async () => {
  const { guard } = rig(HOSTS, {}, async () => Promise.reject(new Error('connect ECONNREFUSED 93.184.216.34:443 with header authorization: Bearer abc')));
  const error = await guard.send(await guard.check('demo-shop', 'https://api.partner.example/'), REQUEST).catch((caught: unknown) => caught);
  assert.equal((error as { code?: string }).code, 'unavailable');
  assert.equal(JSON.stringify([error, String(error), (error as Error).message]).includes('Bearer abc'), false);
});

test('a private or plain destination is reachable only through an entry the operator gave, for exactly that origin and those tenants', async () => {
  const allow = [{ origin: 'http://127.0.0.1:8080' }, { origin: 'https://inside.partner.example', tenants: ['demo-shop'] }, { origin: 'postgres://10.9.9.9:5432', tenants: ['demo-shop'] }];
  const { guard } = rig(HOSTS, { allow });

  assert.equal((await guard.check('demo-shop', 'http://127.0.0.1:8080/api')).address, '127.0.0.1');
  assert.equal((await guard.check('demo-hotel', 'http://127.0.0.1:8080/api')).address, '127.0.0.1', 'an entry without tenants is for all');
  for (const url of ['http://127.0.0.1:8081/api', 'https://127.0.0.1:8080/api', 'http://127.0.0.2:8080/api', 'http://localhost:8080/api', 'http://127.0.0.1/api']) await assert.rejects(guard.check('demo-shop', url), { code: 'forbidden' }, url);

  assert.equal((await guard.check('demo-shop', 'https://inside.partner.example/x')).address, '10.1.2.3');
  await assert.rejects(guard.check('demo-hotel', 'https://inside.partner.example/x'), { code: 'forbidden' }, 'an entry for one tenant is not for another');
  await assert.rejects(guard.check('demo-shop', 'http://inside.partner.example/x'), { code: 'forbidden' }, 'the scheme is part of the origin');

  // The same check for an address that is not a URL of the web.
  assert.equal((await guard.checkHost('demo-shop', 'postgres', '10.9.9.9', 5432, false)).address, '10.9.9.9');
  await assert.rejects(guard.checkHost('demo-hotel', 'postgres', '10.9.9.9', 5432, false), { code: 'forbidden' });
  await assert.rejects(guard.checkHost('demo-shop', 'postgres', '10.9.9.9', 5433, false), { code: 'forbidden' });
  await assert.rejects(guard.checkHost('demo-shop', 'postgres', '93.184.216.34', 5432, true), { code: 'forbidden' }, 'an unencrypted connection needs an entry even to a public address');
  assert.equal((await guard.checkHost('demo-shop', 'postgres', '93.184.216.34', 5432, false)).address, '93.184.216.34');

  for (const origin of ['127.0.0.1:8080', 'http://127.0.0.1:8080/path', 'http://user@127.0.0.1', 'http://127.0.0.1:99999', 'unknown://127.0.0.1', '']) assert.throws(() => createOutbound({ allow: [{ origin }] }), { code: 'validation_failed' }, origin);
  assert.throws(() => createOutbound({ allow: [{ origin: 'http://127.0.0.1:8080', tenants: ['Not A Tenant'] }] }));
});

test('only a destination the guard itself checked can be sent to, and a header cannot carry a line break', async () => {
  const { guard, sent } = rig(HOSTS);
  const forged: Pinned = { url: 'http://169.254.169.254/', scheme: 'http', hostname: '169.254.169.254', port: 80, address: '169.254.169.254', family: 4 };
  await assert.rejects(guard.send(forged, REQUEST), { code: 'forbidden' });
  const pinned = await guard.check('demo-shop', 'https://api.partner.example/');
  await assert.rejects(guard.send({ ...pinned }, REQUEST), { code: 'forbidden' }, 'a copy is not the checked destination');
  await assert.rejects(guard.send(pinned, { ...REQUEST, headers: { 'x-note': 'a\r\nhost: evil.example' } }), { code: 'validation_failed' });
  await assert.rejects(guard.send(pinned, { ...REQUEST, headers: { 'x note': 'a' } }), { code: 'validation_failed' });
  assert.equal(sent.length, 0);
});

test('without a resolver only numbers can be reached, and without a transport nothing can', async () => {
  const guard = createOutbound();
  await assert.rejects(guard.check('demo-shop', 'https://api.partner.example/'), { code: 'unavailable' });
  const pinned = await guard.check('demo-shop', 'https://93.184.216.34/');
  await assert.rejects(guard.send(pinned, REQUEST), { code: 'unavailable' });
});
