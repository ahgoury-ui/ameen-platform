/** What Kubernetes refuses of a NetworkPolicy when it is applied, and no schema of its fields says. */
import { isIP } from 'node:net';

/** @typedef {Record<string, any>} Plain */

/** The groups of 16 bits of an IPv6 address. @param {string} address */
function groupsOf(address) {
  const text = address.replace(/(\d+)\.(\d+)\.(\d+)\.(\d+)$/, (_, a, b, c, d) => `${(Number(a) * 256 + Number(b)).toString(16)}:${(Number(c) * 256 + Number(d)).toString(16)}`);
  const [head = '', tail] = text.split('::');
  const [before, after] = [head, tail ?? ''].map((part) => (part === '' ? [] : part.split(':').map((group) => parseInt(group, 16))));
  return [...(before ?? []), ...Array.from({ length: 8 - (before?.length ?? 0) - (after?.length ?? 0) }, () => 0), ...(after ?? [])];
}

/**
 * A block as the Go of Kubernetes reads it: an IPv4 address written as IPv6 (`::ffff:…`) is one of IPv4.
 * @param {string} cidr @returns {{ family: 4 | 6, bits: string, prefix: number } | undefined}
 */
function blockOf(cidr) {
  const [address = '', length = ''] = cidr.split('/');
  const written = isIP(address);
  const prefix = Number(length);
  if (written === 0 || !/^\d+$/.test(length) || prefix > (written === 4 ? 32 : 128)) return undefined;
  const binary = (/** @type {number[]} */ numbers, /** @type {number} */ size) => numbers.map((one) => one.toString(2).padStart(size, '0')).join('');
  if (written === 4) return { family: 4, bits: binary(address.split('.').map(Number), 8), prefix };
  const bits = binary(groupsOf(address), 16);
  return bits.startsWith(`${'0'.repeat(80)}${'1'.repeat(16)}`) ? { family: 4, bits: bits.slice(96), prefix } : { family: 6, bits, prefix };
}

/** Whether Kubernetes takes `except` as a part of `cidr`. @param {string} cidr @param {string} except */
function isPart(cidr, except) {
  const [whole, part] = [blockOf(cidr), blockOf(except)];
  return whole !== undefined && part !== undefined && whole.family === part.family && part.prefix > whole.prefix && part.bits.slice(0, whole.prefix) === whole.bits.slice(0, whole.prefix);
}

/** Every exception that is no part of its block: Kubernetes refuses the whole policy for one. @param {readonly Plain[]} objects @returns {string[]} */
export function exceptsOutside(objects) {
  return objects.filter(({ kind }) => kind === 'NetworkPolicy').flatMap(({ metadata, spec }) => {
    const peers = [...(spec.egress ?? []).flatMap((/** @type {Plain} */ { to = [] }) => to), ...(spec.ingress ?? []).flatMap((/** @type {Plain} */ { from = [] }) => from)];
    return peers.flatMap(({ ipBlock }) => (ipBlock?.except ?? []).filter((/** @type {string} */ except) => !isPart(ipBlock.cidr, except)).map((/** @type {string} */ except) => `NetworkPolicy/${metadata.name}: ${except} is not a part of ${ipBlock.cidr}`));
  });
}
