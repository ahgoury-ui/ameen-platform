/**
 * The runtime's own HTTP client and name resolver behind the guard's two ports. `fetch` cannot be
 * told which address to connect to, so requests go through `node:http` and `node:https`, whose
 * look-up is replaced by the pinned address: the name is still what the certificate is checked
 * against and what the `Host` header says. The composition root passes these to `createOutbound`.
 */
import { lookup } from 'node:dns/promises';
import { request as httpRequest, type IncomingMessage, type RequestOptions } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { ErrorCodes } from '@ameen/kernel';
import { fail } from '../common.js';
import type { Resolver, Transport, TransportReply, TransportRequest } from './guard.js';

type LookupCallback = (error: Error | null, address: string | { address: string; family: number }[], family?: number) => void;

function readReply(response: IncomingMessage, limit: number): Promise<TransportReply> {
  return new Promise((resolve, reject) => {
    const parts: Buffer[] = [];
    let size = 0;
    response.on('data', (part: Buffer) => {
      size += part.byteLength;
      if (size > limit) {
        response.destroy();
        reject(fail(ErrorCodes.UNAVAILABLE, 'response_too_large', { status: response.statusCode ?? 0 }));
      } else parts.push(part);
    });
    response.on('error', () => reject(fail(ErrorCodes.UNAVAILABLE, 'network_failure')));
    response.on('end', () => {
      const headers: Record<string, string> = {};
      for (const [name, value] of Object.entries(response.headers)) {
        if (value !== undefined) headers[name.toLowerCase()] = Array.isArray(value) ? value.join(', ') : value;
      }
      resolve({ status: response.statusCode ?? 0, headers, body: new Uint8Array(Buffer.concat(parts)) });
    });
  });
}

function send(request: TransportRequest): Promise<TransportReply> {
  return new Promise((resolve, reject) => {
    const url = new URL(request.url);
    const options: RequestOptions = {
      method: request.method,
      headers: { ...request.headers },
      // No shared connections: a connection is made for this request, to this address.
      agent: false,
      signal: request.signal,
      lookup: (_hostname: string, lookupOptions: { all?: boolean | undefined }, callback: LookupCallback) =>
        lookupOptions.all ? callback(null, [{ address: request.address, family: request.family }]) : callback(null, request.address, request.family),
    };
    const outgoing = (url.protocol === 'https:' ? httpsRequest : httpRequest)(url, options, (response) => {
      readReply(response, request.maxResponseBytes).then(resolve, reject);
    });
    outgoing.on('error', () => reject(fail(request.signal.aborted ? ErrorCodes.TIMEOUT : ErrorCodes.UNAVAILABLE, request.signal.aborted ? 'aborted' : 'network_failure')));
    outgoing.end(request.body);
  });
}

/** Sends over the runtime's HTTP client, to the pinned address only. Redirects are returned as they are, never followed. */
export function createNodeTransport(): Transport {
  return send;
}

/** Every address the system resolver gives for a name. */
export function createDnsResolver(): Resolver {
  return async (hostname) => (await lookup(hostname, { all: true, verbatim: true })).map(({ address, family }) => ({ address, family: family === 6 ? 6 : 4 }));
}
