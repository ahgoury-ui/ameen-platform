/**
 * Where a request came from. The peer of the connection is the only thing known for certain; what
 * a forwarded header says counts only when that peer is a proxy the operator named, and then only
 * as far as an unbroken chain of named proxies goes.
 */
import type { IncomingMessage } from 'node:http';
import { BlockList, isIP } from 'node:net';
import { ErrorCodes, PlatformError } from '@ameen/kernel';

/** What an operator writes to say that no proxy stands in front. */
export const NO_PROXIES = 'none';

export interface Addresses {
  /** The address requests are counted under. An IPv6 address counts as its /64 network, which one customer holds as a whole. */
  client(request: IncomingMessage): string;
  /** The host name the request was sent to. */
  host(request: IncomingMessage): string | undefined;
}

const plain = (address: string): string => (/^::ffff:\d+\.\d+\.\d+\.\d+$/i.test(address) ? address.slice(7) : address).toLowerCase();

function listOf(entries: readonly string[]): (address: string) => boolean {
  const list = new BlockList();
  for (const entry of entries) {
    const [address = '', bits] = entry.split('/');
    const family = isIP(address);
    const most = family === 4 ? 32 : 128;
    const prefix = bits === undefined ? most : Number(bits);
    if (family === 0 || prefix > most) throw new PlatformError(ErrorCodes.VALIDATION_FAILED, 'TRUSTED_PROXIES must list addresses or CIDR ranges');
    list.addSubnet(address, prefix, family === 4 ? 'ipv4' : 'ipv6');
  }
  return (address) => isIP(address) !== 0 && list.check(address, isIP(address) === 4 ? 'ipv4' : 'ipv6');
}

/** The first four groups of an IPv6 address. */
function network(address: string): string {
  if (isIP(address) !== 6) return address;
  const [head = '', tail] = address.split('%', 1)[0]?.split('::') ?? [];
  const before = head === '' ? [] : head.split(':');
  const after = tail === undefined || tail === '' ? [] : tail.split(':');
  const zeros = tail === undefined ? 0 : Math.max(0, 8 - before.length - after.length);
  const groups = [...before, ...Array.from({ length: zeros }, () => '0'), ...after];
  return `${groups.slice(0, 4).map((group) => group.replace(/^0+(?=.)/, '')).join(':')}::/64`;
}

const lastOf = (value: string | string[] | undefined): string | undefined => (Array.isArray(value) ? value.at(-1) : value)?.split(',').at(-1)?.trim();

export function createAddresses(trustedProxies: readonly string[], forwardedHost: 'believe' | 'ignore' = 'believe'): Addresses {
  const isProxy = listOf(trustedProxies.filter((entry) => entry !== NO_PROXIES));
  const peerOf = (request: IncomingMessage): string => plain(request.socket.remoteAddress ?? 'unknown');
  return {
    client(request) {
      let address = peerOf(request);
      const header = request.headers['x-forwarded-for'];
      const hops = (Array.isArray(header) ? header.join(',') : (header ?? '')).split(',').map((hop) => plain(hop.trim()));
      // From the nearest hop outwards: each was written by the one before it, so the first that is no named proxy is the client.
      while (isProxy(address) && hops.length > 0) {
        const hop = hops.pop() as string;
        if (isIP(hop) === 0) break;
        address = hop;
      }
      return network(address);
    },
    host(request) {
      const forwarded = forwardedHost === 'believe' && isProxy(peerOf(request)) ? lastOf(request.headers['x-forwarded-host']) : undefined;
      return forwarded ?? request.headers.host;
    },
  };
}
