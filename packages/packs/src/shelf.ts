/**
 * The packs of a deployment, several versions of one pack among them. A tenant names a pack by its
 * id and gets the newest version that is loaded, or pins one as `id@version` and gets that or
 * nothing: a pinned version that is not loaded is an outage for the tenant, not another version.
 */
import { ErrorCodes, PlatformError } from './kernel.js';
import type { LoadedPack } from './loader.js';

const ID = /^[a-z][a-z0-9-]{0,63}$/;
const REFERENCE = /^([a-z][a-z0-9-]{0,63})(?:@([0-9A-Za-z][0-9A-Za-z.+-]{0,63}))?$/;

export interface PackReference {
  readonly id: string;
  /** Only when the reference pins one. */
  readonly version?: string;
}

/** Reads `id` or `id@version`; undefined for anything else. */
export function readPackReference(text: unknown): PackReference | undefined {
  const [, id, version] = (typeof text === 'string' && REFERENCE.exec(text)) || [];
  return id === undefined || !ID.test(id) ? undefined : { id, ...(version === undefined ? {} : { version }) };
}

/** Numbers as numbers, part by part; a version with something after a hyphen comes before the same one without. */
export function compareVersions(left: string, right: string): number {
  const read = (text: string): { numbers: number[]; tail: string } => {
    const [main = '', ...tail] = (text.split('+')[0] as string).split('-');
    return { numbers: main.split('.').map((part) => Number.parseInt(part, 10) || 0), tail: tail.join('-') };
  };
  const [a, b] = [read(left), read(right)];
  for (let index = 0; index < Math.max(a.numbers.length, b.numbers.length); index += 1) {
    const difference = (a.numbers[index] ?? 0) - (b.numbers[index] ?? 0);
    if (difference !== 0) return difference;
  }
  if (a.tail === b.tail) return left < right ? -1 : left > right ? 1 : 0;
  if (a.tail === '') return 1;
  return b.tail === '' || a.tail < b.tail ? -1 : 1;
}

export interface Shelf {
  /** The pack a tenant's reference stands for. */
  find(reference: string): LoadedPack | undefined;
  /** Every loaded version of a pack, newest first. */
  versions(id: string): readonly LoadedPack[];
}

export function createShelf(packs: readonly LoadedPack[]): Shelf {
  const byId = new Map<string, LoadedPack[]>();
  for (const pack of packs) {
    const same = byId.get(pack.id) ?? [];
    if (same.some(({ version }) => version === pack.version)) throw new PlatformError(ErrorCodes.CONFLICT, 'packs: one pack was loaded twice');
    byId.set(pack.id, [...same, pack].sort((a, b) => compareVersions(b.version, a.version)));
  }
  const versions = (id: string): readonly LoadedPack[] => byId.get(id) ?? [];
  return Object.freeze({
    versions,
    find(reference: string): LoadedPack | undefined {
      const asked = readPackReference(reference);
      if (!asked) return undefined;
      return asked.version === undefined ? versions(asked.id)[0] : versions(asked.id).find(({ version }) => version === asked.version);
    },
  });
}
