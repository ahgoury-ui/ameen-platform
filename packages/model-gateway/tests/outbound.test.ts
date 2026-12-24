/** The one way out: where requests may go, and what may come back. */
import { ErrorCodes, SecretValue } from '@ameen/kernel';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createOutbound, destinationProblem } from '../src/outbound/guard.js';
import { sseEvents } from '../src/outbound/sse.js';
import { KEY, ManualTime, Net, collect, json, refuses, body } from './fakes.js';

const guard = (net: Net, time = new ManualTime()): ReturnType<typeof createOutbound> => createOutbound({ fetcher: net.fetcher, destinations: [{ url: 'https://a.example/v1' }], wait: time.wait });
const limits = { timeoutMs: 10_000, maxResponseBytes: 100 };

test('a request goes only to a configured origin', async () => {
  const net = new Net(() => json({}));
  const out = guard(net);
  assert.equal((await out.send({ url: 'https://a.example/other', ...limits })).status, 200);
  for (const url of ['http://a.example/', 'https://a.example:8443/', 'https://a.example.evil.example/', 'https://evil.example/', 'https://a.example@evil.example/', 'https://user@a.example/', 'file:///etc/passwd', 'nonsense']) {
    await refuses(out.send({ url, ...limits }), ErrorCodes.FORBIDDEN, 'destination_refused');
  }
  assert.equal(net.sent.length, 1);
});

test('a redirect is not followed', async () => {
  const net = new Net(() => new Response(null, { status: 302, headers: { location: 'https://evil.example/' } }));
  await refuses(guard(net).send({ url: 'https://a.example/', credentials: { authorization: new SecretValue(KEY) }, ...limits }), ErrorCodes.UNAVAILABLE, 'redirect_refused');
  assert.equal(net.sent.length, 1);
  assert.equal(net.sent[0]?.init.redirect, 'manual');
});

test('an answer larger than allowed is not read to its end', async () => {
  const reply = await guard(new Net(() => body('x'.repeat(101), 10))).send({ url: 'https://a.example/', ...limits });
  await refuses(reply.text(), ErrorCodes.UNAVAILABLE, 'response_too_large');
});

test('what the network says is not repeated, and a credential that cannot be a header is not sent', async () => {
  const broken = new Net(() => { throw new Error(`connect failed for ${KEY}`); });
  await refuses(guard(broken).send({ url: 'https://a.example/', ...limits }), ErrorCodes.UNAVAILABLE, 'network_failure');
  const net = new Net(() => json({}));
  await refuses(guard(net).send({ url: 'https://a.example/', credentials: { authorization: new SecretValue(`${KEY}\r\nx: y`) }, ...limits }), ErrorCodes.CREDENTIAL_MISSING, 'credential_malformed');
  assert.equal(net.sent.length, 0);
});

test('destinations: https unless said otherwise, and never a metadata service unless a secret store needs it', () => {
  assert.equal(destinationProblem({ url: 'https://a.example' }), undefined);
  assert.equal(destinationProblem({ url: 'http://127.0.0.1:8080', allowHttp: true }), undefined);
  for (const url of ['http://a.example', 'ftp://a.example', 'https://u:p@a.example', 'https://a.example?x=1', 'https://169.254.169.254', 'https://metadata.google.internal', 'https://metadata.google.internal.', 'https://2852039166', 'https://[::ffff:169.254.169.254]']) {
    assert.notEqual(destinationProblem({ url }), undefined, url);
  }
});

test('events: every line end, cut anywhere, characters of several bytes, and an unfinished last one dropped', async () => {
  const text = ': note\r\nevent: a\r\ndata: é1\r\n\r\ndata:x\rdata: y\r\rdata: 3\n\nid: 1\n\ndata: lost\n';
  for (let size = 1; size < 20; size += 1) {
    const chunks = body(text, size).body as unknown as AsyncIterable<Uint8Array>;
    assert.deepEqual(await collect(sseEvents(chunks)), [{ event: 'a', data: 'é1' }, { event: 'message', data: 'x\ny' }, { event: 'message', data: '3' }], String(size));
  }
});
