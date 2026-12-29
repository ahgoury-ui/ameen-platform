/** A small HTTP client that can say which host it means, whatever address it connects to. For the end-to-end script and tests. */
import { request } from 'node:http';
import { request as secureRequest } from 'node:https';

/**
 * @typedef {object} Call
 * @property {string} [method]
 * @property {string} [token]
 * @property {unknown} [body] sent as JSON; a string or bytes are sent as they are
 * @property {Record<string, string>} [headers]
 * @property {number} [timeoutMs]
 * @property {string} [localAddress]
 * @property {(sofar: Buffer) => boolean} [enough] goes away when it says so; what came until then, or until the server broke off, is the answer
 */
/** @typedef {{ status: number, headers: import('node:http').IncomingHttpHeaders, text: string, bytes: Buffer, json: any, cut?: boolean }} Answer */

/**
 * @param {{ host: string, port: number, ca?: string }} address with `ca`, over TLS, and the certificate is one of that authority
 * @param {string} host the host name the request is for
 * @param {string} path
 * @param {Call} [call]
 * @returns {Promise<Answer>}
 */
export function send(address, host, path, { method, token, body, headers = {}, timeoutMs = 60_000, localAddress, enough } = {}) {
  const payload = body === undefined ? undefined : typeof body === 'string' || body instanceof Uint8Array ? body : JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const outgoing = (address.ca === undefined ? request : secureRequest)({
      ...(address.ca === undefined ? {} : { ca: address.ca, servername: '' }),
      host: address.host, port: address.port, path, method: method ?? (payload === undefined ? 'GET' : 'POST'), agent: false, timeout: timeoutMs, ...(localAddress === undefined ? {} : { localAddress }),
      headers: { host, ...(payload === undefined ? {} : { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(payload)) }), ...(token === undefined ? {} : { authorization: `Bearer ${token}` }), ...headers },
    }, (response) => {
      /** @type {Buffer[]} */
      const parts = [];
      const partly = () => resolve({ status: response.statusCode ?? 0, headers: response.headers, text: '', bytes: Buffer.concat(parts), json: undefined, cut: true });
      response.on('data', (part) => {
        parts.push(part);
        if (enough?.(Buffer.concat(parts))) outgoing.destroy();
      });
      response.on('error', enough ? partly : reject);
      response.on('end', () => {
        const bytes = Buffer.concat(parts);
        const text = bytes.toString('utf8');
        let json;
        try {
          json = JSON.parse(text);
        } catch {
          json = undefined;
        }
        resolve({ status: response.statusCode ?? 0, headers: response.headers, text, bytes, json });
      });
      response.on('close', () => {
        if (!response.complete) enough ? partly() : reject(new Error('the answer was cut off'));
      });
    });
    outgoing.on('timeout', () => outgoing.destroy(new Error('no answer in time')));
    outgoing.on('error', reject);
    outgoing.end(payload);
  });
}

/**
 * The events of a server-sent stream.
 * @param {string} text
 * @returns {{ event: string, data: any }[]}
 */
export function eventsOf(text) {
  return text.split('\n\n').filter((block) => block.startsWith('event: ')).map((block) => {
    const [first = '', second = ''] = block.split('\n');
    return { event: first.slice('event: '.length), data: JSON.parse(second.slice('data: '.length)) };
  });
}
