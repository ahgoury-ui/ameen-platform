/**
 * Which network addresses a tenant's connector may reach. The rule is an allow-list of what is
 * public: an address is refused unless it is plainly a global unicast address, so a range nobody
 * thought of is refused too.
 */

/** The four bytes of a dotted IPv4 address in its one plain spelling, or `undefined`. */
export function parseIpv4(text: string): readonly number[] | undefined {
  const parts = text.split('.');
  if (parts.length !== 4 || parts.some((part) => !/^(0|[1-9]\d{0,2})$/.test(part))) return undefined;
  const bytes = parts.map(Number);
  return bytes.every((byte) => byte <= 255) ? bytes : undefined;
}

/** The eight 16-bit groups of an IPv6 address, or `undefined`. An address with a zone is not accepted. */
export function parseIpv6(text: string): readonly number[] | undefined {
  if (!/^[0-9a-fA-F:.]{2,45}$/.test(text)) return undefined;
  let head = text;
  let tail: number[] = [];
  const lastColon = text.lastIndexOf(':');
  if (text.includes('.')) {
    const v4 = parseIpv4(text.slice(lastColon + 1));
    if (!v4 || lastColon < 0) return undefined;
    tail = [((v4[0] as number) << 8) | (v4[1] as number), ((v4[2] as number) << 8) | (v4[3] as number)];
    // Keep the colon when it is half of a `::`, so the head still shows the gap.
    head = text.slice(0, text[lastColon - 1] === ':' ? lastColon + 1 : lastColon);
  }
  const halves = head.split('::');
  if (halves.length > 2) return undefined;
  const groups = (part: string): number[] | undefined => {
    if (part === '') return [];
    const items = part.split(':');
    return items.every((item) => /^[0-9a-fA-F]{1,4}$/.test(item)) ? items.map((item) => Number.parseInt(item, 16)) : undefined;
  };
  const left = groups(halves[0] as string);
  const right = halves.length === 2 ? groups(halves[1] as string) : [];
  if (!left || !right) return undefined;
  const fixed = left.length + right.length + tail.length;
  if (halves.length === 1 ? fixed !== 8 : fixed > 7) return undefined;
  return [...left, ...new Array<number>(8 - fixed).fill(0), ...right, ...tail];
}

export function ipFamily(text: string): 4 | 6 | undefined {
  return parseIpv4(text) ? 4 : parseIpv6(text) ? 6 : undefined;
}

/** First address and prefix length of every IPv4 range that is not public. */
const IPV4_SPECIAL: readonly (readonly [string, number])[] = [
  ['0.0.0.0', 8], // "this" network
  ['10.0.0.0', 8], // private
  ['100.64.0.0', 10], // shared address space of carriers
  ['127.0.0.0', 8], // loopback
  ['169.254.0.0', 16], // link-local, where machine metadata services live
  ['172.16.0.0', 12], // private
  ['192.0.0.0', 24], // protocol assignments
  ['192.0.2.0', 24], // documentation
  ['192.88.99.0', 24], // former 6to4 relays
  ['192.168.0.0', 16], // private
  ['198.18.0.0', 15], // benchmarking
  ['198.51.100.0', 24], // documentation
  ['203.0.113.0', 24], // documentation
  ['224.0.0.0', 4], // multicast
  ['240.0.0.0', 4], // reserved, and broadcast
];

const toNumber = (bytes: readonly number[]): number => bytes.reduce((sum, byte) => sum * 256 + byte, 0);

function publicIpv4(bytes: readonly number[]): boolean {
  const value = toNumber(bytes);
  return !IPV4_SPECIAL.some(([first, bits]) => {
    const size = 2 ** (32 - bits);
    const start = toNumber(parseIpv4(first) as readonly number[]);
    return value >= start && value < start + size;
  });
}

/**
 * Only `2000::/3` is global unicast, and inside it some ranges are not: protocol assignments
 * (with Teredo), documentation, and 6to4, which carries an IPv4 address inside. Everything
 * outside it is refused as a whole: unspecified, loopback, IPv4-mapped and IPv4-compatible
 * addresses, the NAT64 prefix, unique local, link-local, site-local and multicast.
 */
function publicIpv6(groups: readonly number[]): boolean {
  const [first = 0, second = 0] = groups;
  if ((first & 0xe000) !== 0x2000) return false;
  if (first === 0x2001 && second < 0x0200) return false; // 2001::/23
  if (first === 0x2001 && second === 0x0db8) return false; // 2001:db8::/32
  if (first === 0x2002) return false; // 2002::/16
  if (first === 0x3fff && second < 0x1000) return false; // 3fff::/20
  return true;
}

/** Whether the text is an IP address that may be reached without an operator's explicit permission. */
export function isPublicAddress(address: string): boolean {
  const v4 = parseIpv4(address);
  if (v4) return publicIpv4(v4);
  const v6 = parseIpv6(address);
  return v6 !== undefined && publicIpv6(v6);
}
