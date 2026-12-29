/** How this deployment seals what its store keeps: the same for the server and for the program that looks at a restored copy. */
import { createLocalKeyService, memoryKeyVault, type PlatformConfig } from '@ameen/kernel';
import type { SealingOptions } from '@ameen/store';
import { fileKeyVault, parseWrappingKeys } from './file-vault.js';
import { SEALING_PLAN } from './plan.js';

/**
 * `wrappingText`: what the secret of WRAPPING_KEY_REF holds, if there is one. `unwrapped` is called
 * when the keys of the tenants will be kept as they are, which production refuses before it comes here.
 * `adopting` is called when keys that are kept as they are will be taken and sealed: the one start, or
 * the few, in which a deployment moves from no wrapping key to one.
 */
export interface SealingNotices {
  readonly unwrapped?: () => void;
  readonly adopting?: () => void;
  /** A key of a tenant could not be sealed again under the first wrapping key: the earlier one is still needed. */
  readonly notRenewed?: (error: unknown) => void;
}

export function sealingFor({ store, keys }: PlatformConfig, wrappingText: string | undefined, notices: SealingNotices = {}): SealingOptions {
  const { unwrapped = () => undefined, adopting = () => undefined, notRenewed = () => undefined } = notices;
  const directory = keys.directory ?? (store.kind === 'sqlite' ? `${store.path ?? ''}.keys` : undefined);
  // What is gone with the process needs no key that outlives it.
  if (directory === undefined && store.kind === 'memory') return { keys: createLocalKeyService(memoryKeyVault(), { name: 'memory' }), plan: SEALING_PLAN };
  const wrapping = wrappingText === undefined ? [] : parseWrappingKeys(wrappingText);
  if (wrapping.length === 0) unwrapped();
  const adoptUnsealed = keys.unsealed === 'adopt' && wrapping.length > 0;
  if (adoptUnsealed) adopting();
  // Without a directory every node finds the keys in the database, and so does a backup of it: the guide says what that means.
  if (directory === undefined) return { keys: { inStore: wrapping, adoptUnsealed, onError: notRenewed }, plan: SEALING_PLAN };
  return { keys: createLocalKeyService(fileKeyVault({ directory, wrapping, adoptUnsealed, onError: notRenewed }), { name: 'file' }), plan: SEALING_PLAN };
}
