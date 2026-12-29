/**
 * Asks the edge of a deployment, from outside, whether it agrees keys with the hybrid group
 * X25519MLKEM768 (TLS 1.3): the post-quantum-ready key exchange of docs/guides/edge.md. It opens a
 * connection that offers that group and no other; an edge that completes the handshake has it. It
 * sends no request and reads nothing. It needs no part of the platform: node and this file.
 *
 * Usage: node tools/check-edge.mjs <host>[:<port>] [options]
 *   --servername <name>  the name to ask for, where it is not the host that is connected to
 *   --ca <file>          certificates to trust beside those of the system, in PEM
 *   --insecure           do not check the certificate: the answer is then about whoever answered
 *   --timeout <ms>       how long each connection may take (default 10000)
 *   --json               print the result as JSON
 *   --psk <file>         for the tests of this script: a key both sides know, in hex, in place of a certificate
 * Exit code: 0 the edge offers it, 1 the edge answers over TLS and does not offer it,
 *            2 the check could not be made (nobody answers, the certificate is not trusted, or this node cannot offer the group).
 * This says what one edge did for one connection at one moment. It says nothing about the path
 * behind the edge, and nothing about signatures or certificates, which are classical.
 */
import { readFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { pathToFileURL } from 'node:url';
import tls from 'node:tls';
import { parseArgs } from 'node:util';

export const HYBRID = 'X25519MLKEM768';
const CLASSICAL = 'X25519:P-256:P-384';

/** Whether this node can offer the group at all: it needs OpenSSL 3.5 or later. */
export function canOffer() {
  try {
    tls.createSecureContext({ ecdhCurve: HYBRID });
    return true;
  } catch {
    return false;
  }
}

/**
 * One handshake that offers only `groups`.
 * @param {{ host: string, port: number, servername?: string, ca?: string, psk?: Buffer, timeoutMs?: number }} edge
 * @param {string} groups @param {string} minVersion
 * @returns {Promise<{ ok: true, protocol: string | null, group: string | undefined, trusted: boolean, why: string } | { ok: false, code: string, message: string }>}
 */
function handshake(edge, groups, minVersion) {
  const { host, port, servername = host, ca, psk, timeoutMs = 10_000 } = edge;
  return new Promise((resolve) => {
    /** @type {import('node:tls').ConnectionOptions} */
    const options = { host, port, ...(isIP(servername) ? {} : { servername }), minVersion: /** @type {import('node:tls').SecureVersion} */ (minVersion), ecdhCurve: groups, rejectUnauthorized: false, ...(ca === undefined ? {} : { ca: [...tls.rootCertificates, ca] }) };
    // Without a certificate there is nobody to name; the group is agreed in the same way.
    if (psk) Object.assign(options, { ciphers: 'TLS_AES_128_GCM_SHA256:PSK', pskCallback: () => ({ psk, identity: 'ameen' }), checkServerIdentity: () => undefined });
    const socket = tls.connect(options, () => {
      const group = socket.getEphemeralKeyInfo();
      const done = { ok: /** @type {const} */ (true), protocol: socket.getProtocol(), group: group && 'name' in group ? String(group.name) : undefined, trusted: socket.authorized || psk !== undefined, why: String(socket.authorizationError ?? '') };
      socket.destroy();
      resolve(done);
    });
    socket.setTimeout(timeoutMs, () => socket.destroy(Object.assign(new Error(`no answer within ${timeoutMs} ms`), { code: 'ETIMEDOUT' })));
    socket.on('error', (/** @type {NodeJS.ErrnoException} */ error) => resolve({ ok: false, code: String(error.code ?? 'ERROR'), message: error.message.split('\n')[0] ?? '' }));
  });
}

/**
 * @typedef {{ verdict: 'offered' | 'not_offered' | 'unknown', exit: 0 | 1 | 2, edge: string, detail: string, protocol?: string | null, group?: string }} EdgeResult
 * @param {{ host: string, port: number, servername?: string, ca?: string, psk?: Buffer, timeoutMs?: number, insecure?: boolean }} edge
 * @returns {Promise<EdgeResult>}
 */
export async function probeEdge(edge) {
  const name = `${edge.servername ?? edge.host}:${edge.port}`;
  /** @param {string} detail @returns {EdgeResult} */
  const unknown = (detail) => ({ verdict: 'unknown', exit: 2, edge: name, detail });
  if (!canOffer()) return unknown(`this node (${process.version}, OpenSSL ${process.versions.openssl}) cannot offer ${HYBRID}: run the check with Node 24 on OpenSSL 3.5 or later`);
  const hybrid = await handshake(edge, HYBRID, 'TLSv1.3');
  const untrusted = (/** @type {{ trusted: boolean, why: string }} */ answer) => !answer.trusted && edge.insecure !== true;
  if (hybrid.ok) {
    if (untrusted(hybrid)) return unknown(`the certificate that was shown is not trusted (${hybrid.why}), so this is not known to be the edge of ${name}; give --ca <file>, or --insecure to ask whoever answers`);
    return { verdict: 'offered', exit: 0, edge: name, protocol: hybrid.protocol, group: HYBRID, detail: `a ${hybrid.protocol} connection that offered ${HYBRID} and no other group was accepted${edge.insecure ? '; the certificate was not checked' : ''}` };
  }
  // Refused: is anybody there who speaks TLS with the groups of before?
  const classical = await handshake(edge, CLASSICAL, 'TLSv1.2');
  if (!classical.ok) return unknown(`no TLS connection could be made, with ${HYBRID} (${hybrid.code}: ${hybrid.message}) or without (${classical.code}: ${classical.message})`);
  if (untrusted(classical)) return unknown(`the certificate that was shown is not trusted (${classical.why}), so this is not known to be the edge of ${name}; give --ca <file>, or --insecure to ask whoever answers`);
  return { verdict: 'not_offered', exit: 1, edge: name, protocol: classical.protocol, ...(classical.group === undefined ? {} : { group: classical.group }), detail: `the edge answers over ${classical.protocol}${classical.group === undefined ? '' : ` with ${classical.group}`} and refused a connection that offered only ${HYBRID} (${hybrid.code})` };
}

/** @param {readonly string[]} args */
function readArguments(args) {
  const { values, positionals } = parseArgs({ args: [...args], allowPositionals: true, options: { servername: { type: 'string' }, ca: { type: 'string' }, insecure: { type: 'boolean', default: false }, timeout: { type: 'string' }, json: { type: 'boolean', default: false }, psk: { type: 'string' } } });
  const [target, ...rest] = positionals;
  const found = /^(\[[0-9a-fA-F:]+\]|[^:\s/]+)(?::(\d{1,5}))?$/.exec(target ?? '');
  if (!found || rest.length > 0) throw new Error('name one edge: <host> or <host>:<port>, without https://');
  const [, host = '', port = '443'] = found;
  const timeoutMs = values.timeout === undefined ? 10_000 : Number(values.timeout);
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 100 || Number(port) < 1 || Number(port) > 65_535) throw new Error('--timeout is a number of milliseconds from 100 on, and a port is 1 to 65535');
  return {
    json: values.json,
    edge: {
      host: host.replace(/^\[|\]$/g, ''), port: Number(port), timeoutMs, insecure: values.insecure,
      ...(values.servername === undefined ? {} : { servername: values.servername }),
      ...(values.ca === undefined ? {} : { ca: readFileSync(values.ca, 'utf8') }),
      ...(values.psk === undefined ? {} : { psk: Buffer.from(readFileSync(values.psk, 'utf8').trim(), 'hex') }),
    },
  };
}

const WORDS = { offered: 'OFFERED', not_offered: 'NOT OFFERED', unknown: 'NOT CHECKED' };

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const { json, edge } = readArguments(process.argv.slice(2));
    const result = await probeEdge(edge);
    if (json) console.log(JSON.stringify(result, null, 2));
    else (result.exit === 0 ? console.log : console.error)(`check-edge: ${WORDS[result.verdict]} ${HYBRID} at ${result.edge}: ${result.detail}`);
    process.exitCode = result.exit;
  } catch (error) {
    console.error(`check-edge: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 2;
  }
}
