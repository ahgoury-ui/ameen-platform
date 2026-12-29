/**
 * The script that asks an edge for the hybrid key exchange, against edges made here: one that
 * offers X25519MLKEM768, one that has only the groups of before, and nobody at all. The edges take
 * a key both sides know in place of a certificate, so that no private key lies in the repository;
 * the group is agreed in the same way. Against the program of the recipes: tools/test-compose.mjs.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import net from 'node:net';
import tls from 'node:tls';
import { HYBRID, canOffer, judge, probeEdge } from '../check-edge.mjs';
import { makeTree, repoRoot } from './helpers.js';

const PSK = Buffer.alloc(32, 7);

/** An edge that agrees keys with these groups and no others. */
async function edgeWith(t: TestContext, groups: string): Promise<number> {
  const server = tls.createServer({ minVersion: 'TLSv1.3', ciphers: 'TLS_AES_128_GCM_SHA256:PSK', ecdhCurve: groups, pskCallback: () => PSK }, (socket) => socket.end());
  server.on('tlsClientError', () => undefined);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  return (server.address() as { port: number }).port;
}

/** The script as an operator runs it. Not spawnSync: the edge it asks lives in this process. */
function run(cwd: string, args: readonly string[]): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [join(repoRoot, 'tools/check-edge.mjs'), ...args], { cwd });
    let [stdout, stderr] = ['', ''];
    child.stdout.on('data', (part: Buffer) => (stdout += part.toString()));
    child.stderr.on('data', (part: Buffer) => (stderr += part.toString()));
    child.on('exit', (status) => resolve({ status, stdout, stderr }));
  });
}

test('an edge that offers the hybrid group is told as such: exit 0', async (t) => {
  if (!canOffer()) return t.skip('this node cannot offer X25519MLKEM768');
  const port = await edgeWith(t, `${HYBRID}:X25519`);
  const result = await probeEdge({ host: '127.0.0.1', port, psk: PSK });
  assert.deepEqual([result.verdict, result.exit, result.protocol, result.group], ['offered', 0, 'TLSv1.3', HYBRID]);
  const directory = makeTree(t, { psk: PSK.toString('hex') });
  const told = await run(directory, [`127.0.0.1:${port}`, '--psk', 'psk']);
  assert.equal(told.status, 0, told.stderr);
  assert.match(told.stdout, /^check-edge: OFFERED X25519MLKEM768 at 127\.0\.0\.1:\d+: a TLSv1\.3 connection that offered X25519MLKEM768 and no other group was accepted\n$/);
});

test('an edge without the hybrid group makes the script fail: exit 1, and it says what the edge does offer', async (t) => {
  if (!canOffer()) return t.skip('this node cannot offer X25519MLKEM768');
  const port = await edgeWith(t, 'X25519:P-256');
  const result = await probeEdge({ host: '127.0.0.1', port, psk: PSK });
  assert.deepEqual([result.verdict, result.exit, result.group], ['not_offered', 1, 'X25519']);
  const directory = makeTree(t, { psk: PSK.toString('hex') });
  const told = await run(directory, [`127.0.0.1:${port}`, '--psk', 'psk']);
  assert.equal(told.status, 1);
  assert.equal(told.stdout, '');
  assert.match(told.stderr, /^check-edge: NOT OFFERED X25519MLKEM768 at 127\.0\.0\.1:\d+: the edge answers over TLSv1\.3 with X25519 and refused a connection that offered only X25519MLKEM768/);
  const json = await run(directory, [`127.0.0.1:${port}`, '--psk', 'psk', '--json']);
  assert.deepEqual([json.status, (JSON.parse(json.stdout) as { verdict: string }).verdict], [1, 'not_offered']);
});

test('where nobody answers, or the address is not one, the check was not made: exit 2, which is neither answer', async (t) => {
  const port = await edgeWith(t, 'X25519');
  const closed = tls.createServer({});
  await new Promise<void>((resolve) => closed.listen(0, '127.0.0.1', resolve));
  const free = (closed.address() as { port: number }).port;
  await new Promise((resolve) => closed.close(resolve));
  const directory = makeTree(t, {});
  const nobody = await run(directory, [`127.0.0.1:${free}`, '--timeout', '2000']);
  assert.equal(nobody.status, 2);
  assert.match(nobody.stderr, /NOT CHECKED X25519MLKEM768 at 127\.0\.0\.1:\d+: no TLS connection could be made/);
  for (const args of [[], ['https://example.test'], [`127.0.0.1:${port}`, 'more'], ['127.0.0.1:99999'], [`127.0.0.1:${port}`, '--timeout', '1']]) {
    const refused = await run(directory, args);
    assert.deepEqual([refused.status, refused.stdout], [2, ''], args.join(' '));
  }
});

test('an edge that has only a group few clients use still answers, so it is told as not offering the hybrid one: exit 1, not "not checked"', async (t) => {
  if (!canOffer()) return t.skip('this node cannot offer X25519MLKEM768');
  const port = await edgeWith(t, 'P-521');
  const result = await probeEdge({ host: '127.0.0.1', port, psk: PSK });
  assert.deepEqual([result.verdict, result.exit], ['not_offered', 1], result.detail);
  assert.match(String(result.group), /521/);
});

/** Something on the way to an edge that does with the longer first message of the hybrid group as it is told, and passes every other on. */
async function wayTo(t: TestContext, edge: number, long: 'reset' | 'leave'): Promise<number> {
  const way = net.createServer((client) => {
    client.on('error', () => undefined);
    client.once('data', (first) => {
      // The share of ML-KEM-768 alone is 1184 bytes; a first message with the groups of before is a few hundred.
      if (first.length > 1000) {
        if (long === 'reset') client.resetAndDestroy();
        return;
      }
      const onward = net.connect(edge, '127.0.0.1', () => {
        onward.write(first);
        client.pipe(onward).pipe(client);
      });
      onward.on('error', () => client.destroy());
      t.after(() => onward.destroy());
    });
    t.after(() => client.destroy());
  });
  await new Promise<void>((resolve) => way.listen(0, '127.0.0.1', resolve));
  t.after(() => way.close());
  return (way.address() as { port: number }).port;
}

test('a connection with the hybrid group that is reset or left without an answer says nothing of the edge: exit 2, although the edge answers with other groups', async (t) => {
  if (!canOffer()) return t.skip('this node cannot offer X25519MLKEM768');
  const edge = await edgeWith(t, `${HYBRID}:X25519`);
  const directory = makeTree(t, { psk: PSK.toString('hex') });
  for (const long of ['reset', 'leave'] as const) {
    const port = await wayTo(t, edge, long);
    const result = await probeEdge({ host: '127.0.0.1', port, psk: PSK, timeoutMs: 700 });
    assert.deepEqual([result.verdict, result.exit], ['unknown', 2], `${long}: ${result.detail}`);
    assert.match(result.detail, /the edge answers over TLSv1\.3 with X25519, and the connection that offered only X25519MLKEM768 got no answer over TLS \((ECONNRESET|ETIMEDOUT|EPIPE|ECONNABORTED)[^)]*\): it may have been dropped on the way/, long);
    const told = await run(directory, [`127.0.0.1:${port}`, '--psk', 'psk', '--timeout', '700']);
    assert.equal(told.status, 2, long);
    assert.match(told.stderr, /^check-edge: NOT CHECKED X25519MLKEM768/, long);
  }
});

test('a certificate that is not trusted gives no verdict, whichever way the handshakes went; with --insecure the answer is about whoever answered', () => {
  const stranger = { ok: true as const, protocol: 'TLSv1.3', group: 'X25519', trusted: false, why: 'DEPTH_ZERO_SELF_SIGNED_CERT' };
  const refused = { ok: false as const, code: 'ERR_SSL_TLSV1_ALERT_HANDSHAKE_FAILURE', message: 'handshake failure' };
  const offered = judge({ name: 'edge.example:443' }, { ...stranger, group: HYBRID }, undefined);
  assert.deepEqual([offered.verdict, offered.exit], ['unknown', 2]);
  assert.match(offered.detail, /the certificate that was shown is not trusted \(DEPTH_ZERO_SELF_SIGNED_CERT\), so this is not known to be the edge of edge\.example:443/);
  const without = judge({ name: 'edge.example:443' }, refused, stranger);
  assert.deepEqual([without.verdict, without.exit], ['unknown', 2]);
  assert.match(without.detail, /is not trusted/);
  // Asked for: then it is said, and the line says that the certificate was not checked.
  const asked = judge({ name: 'edge.example:443', insecure: true }, { ...stranger, group: HYBRID }, undefined);
  assert.deepEqual([asked.verdict, asked.exit], ['offered', 0]);
  assert.match(asked.detail, /the certificate was not checked/);
  assert.deepEqual(judge({ name: 'edge.example:443', insecure: true }, refused, stranger).exit, 1);
  // And a trusted one decides by the handshakes alone.
  assert.deepEqual(judge({ name: 'edge.example:443' }, refused, { ...stranger, trusted: true, why: '' }).exit, 1);
  assert.deepEqual(judge({ name: 'edge.example:443' }, { ok: false, code: 'ECONNRESET', message: 'read ECONNRESET' }, { ...stranger, trusted: true, why: '' }).exit, 2);
  assert.deepEqual(judge({ name: 'edge.example:443' }, refused, { ok: false, code: 'ECONNREFUSED', message: 'refused' }).exit, 2);
});
