/**
 * Loads packs: read the files, verify the signature, and only then parse, check and freeze. A
 * pack that fails anywhere does not load, and nothing of it is kept.
 */
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { ErrorCodes, PlatformError, cryptoRegistry, deepFreeze, type CryptoRegistry } from './kernel.js';
import { readContent, type PackContent } from './content.js';
import { readPackFiles, type PackFiles } from './files.js';
import { createHooks, type HookModules, type PackHook } from './hooks.js';
import { MAX_PACKS_COST } from './patterns.js';
import { checkReferences } from './references.js';
import { Issues } from './schema.js';
import { readPackReference } from './shelf.js';
import { trustOf, verifyPack, type TrustPolicy, type Verified } from './signature.js';

/** A pack that was verified and is valid as a whole. Frozen. */
export interface LoadedPack {
  readonly id: string;
  readonly version: string;
  readonly content: PackContent;
  readonly hooks: ReadonlyMap<string, PackHook>;
  readonly signature: Verified;
  /** What its different patterns can need on one message, in nanoseconds. */
  readonly patternCost: number;
}

export interface LoaderOptions {
  readonly trust: TrustPolicy;
  readonly hooks?: HookModules;
  readonly crypto?: CryptoRegistry;
}

export interface PackLoader {
  /** From a directory, whose name must be the pack's id. */
  load(directory: string): Promise<LoadedPack>;
  /** From files that are already in memory. */
  loadFiles(files: PackFiles, id: string): LoadedPack;
  /** Every pack below a directory, or none of them: one that does not load fails the call. With `ids`, only those. */
  loadAll(directory: string, ids?: readonly string[]): Promise<readonly LoadedPack[]>;
}

/** Parses and checks files, whoever made them. For tools and tests: what is served must come through a loader, which verifies first. */
export function checkFiles(files: PackFiles, hooks: HookModules = {}): { readonly content: PackContent; readonly hooks: ReadonlyMap<string, PackHook>; readonly patternCost: number } {
  const issues = new Issues(MAX_PACKS_COST);
  const content = readContent(files, issues);
  issues.refuse('the pack');
  if (!content) throw new PlatformError(ErrorCodes.VALIDATION_FAILED, 'the pack has no pack.json');
  const made = createHooks(hooks, content.manifest, content.tables);
  checkReferences(content, { hooks: new Set(made.keys()), shipped: true }, issues);
  issues.refuse(`the pack ${content.manifest.id}`);
  return { content: deepFreeze(content), hooks: made, patternCost: issues.patterns.cost };
}

const nameOf = (directory: string): string => directory.replace(/[\\/]+$/, '').split(/[\\/]/).at(-1) ?? '';

export function createPackLoader(options: LoaderOptions): PackLoader {
  const crypto = options.crypto ?? cryptoRegistry;
  const trust = trustOf(crypto, options.trust);

  const loadFiles = (files: PackFiles, id: string): LoadedPack => {
    const { identity, ...signature } = verifyPack(crypto, trust, files);
    const { content, hooks, patternCost } = checkFiles(files, options.hooks);
    const { id: own, version } = content.manifest;
    if (own !== identity.id || version !== identity.version) throw new PlatformError(ErrorCodes.SIGNATURE_INVALID, `pack signature: it is for ${identity.id} ${identity.version}, and the pack is ${own} ${version}`);
    const named = readPackReference(id);
    if (named?.id !== own || (named.version !== undefined && named.version !== version)) throw new PlatformError(ErrorCodes.VALIDATION_FAILED, `the pack in ${id} calls itself ${own}`);
    return Object.freeze({ id: own, version, content, hooks, signature: deepFreeze(signature), patternCost });
  };
  const load = async (directory: string): Promise<LoadedPack> => loadFiles(await readPackFiles(directory), nameOf(directory));

  return Object.freeze({
    load,
    loadFiles,
    async loadAll(directory: string, ids?: readonly string[]): Promise<readonly LoadedPack[]> {
      let found: readonly string[];
      try {
        found = ids ?? (await readdir(directory, { withFileTypes: true })).filter((entry) => entry.isDirectory()).map(({ name }) => name).sort();
      } catch (error) {
        throw new PlatformError(ErrorCodes.UNAVAILABLE, 'the directory of packs cannot be read', { cause: error });
      }
      if (found.some((name) => readPackReference(name) === undefined)) throw new PlatformError(ErrorCodes.VALIDATION_FAILED, 'a directory among the packs has a name no pack can have');
      return Promise.all(found.map((name) => load(join(directory, name))));
    },
  } satisfies PackLoader);
}
