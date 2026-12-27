/** The inventory in the store: one document, changed only by compare-and-set, so that every node decides from the same. */
import { ErrorCodes, PlatformError, isPlatformError, type JsonObject, type StoragePort, type TenantScope } from '@ameen/kernel';
import type { ModelEntry, ModelStage } from './types.js';

const COLLECTION = 'models.inventory';
const ID = 'current';
const TRIES = 10;
/** Entries of models that are gone. Older ones are left out; their reports and the ledger stay. */
const MOST_GONE = 100;
const GONE: readonly ModelStage[] = ['rejected', 'rolled_back', 'withdrawn'];

export const conflict = (detail: string): PlatformError => new PlatformError(ErrorCodes.CONFLICT, `models: ${detail}`);

export interface Inventory {
  /** `undefined` before a first start. */
  read(): Promise<readonly ModelEntry[] | undefined>;
  /** Writes the first inventory. `false` when another node did. */
  begin(entries: readonly ModelEntry[]): Promise<boolean>;
  /** Changes one entry from a stage it is in. `change` may be asked again, and refuses by throwing. */
  change(id: string, from: readonly ModelStage[], change: (entry: ModelEntry, all: readonly ModelEntry[]) => ModelEntry): Promise<ModelEntry>;
  add(entry: (all: readonly ModelEntry[]) => ModelEntry): Promise<ModelEntry>;
}

function kept(entries: readonly ModelEntry[]): readonly ModelEntry[] {
  const gone = entries.filter(({ stage }) => GONE.includes(stage));
  const old = new Set(gone.slice(0, Math.max(0, gone.length - MOST_GONE)));
  return entries.filter((entry) => !old.has(entry));
}

export function createInventory(documents: StoragePort['documents'], scope: TenantScope): Inventory {
  const load = async (): Promise<{ readonly entries: readonly ModelEntry[]; readonly version: number } | undefined> => {
    const found = await documents.get(scope, COLLECTION, ID);
    return found && { entries: found.value['entries'] as unknown as readonly ModelEntry[], version: found.version };
  };
  const save = (entries: readonly ModelEntry[], ifVersion: number): Promise<unknown> => documents.put(scope, COLLECTION, ID, JSON.parse(JSON.stringify({ entries: kept(entries) })) as JsonObject, { ifVersion });
  const lost = (error: unknown): boolean => isPlatformError(error) && error.code === ErrorCodes.CONFLICT;
  async function update(make: (entries: readonly ModelEntry[]) => { readonly entries: readonly ModelEntry[]; readonly entry: ModelEntry }): Promise<ModelEntry> {
    for (let attempt = 1; ; attempt += 1) {
      const found = await load();
      if (!found) throw conflict('there is no inventory yet');
      const { entries, entry } = make(found.entries);
      try {
        await save(entries, found.version);
        return entry;
      } catch (error) {
        if (!lost(error) || attempt === TRIES) throw error;
      }
    }
  }
  return {
    read: async () => (await load())?.entries,
    async begin(entries) {
      try {
        await save(entries, 0);
        return true;
      } catch (error) {
        if (lost(error)) return false;
        throw error;
      }
    },
    change: (id, from, change) => update((all) => {
      const entry = all.find((one) => one.id === id);
      if (!entry) throw new PlatformError(ErrorCodes.NOT_FOUND, 'models: there is no such model in the inventory');
      if (!from.includes(entry.stage)) throw conflict(`this model is ${entry.stage}`);
      const next = change(entry, all);
      return { entry: next, entries: all.map((one) => (one === entry ? next : one)) };
    }),
    add: (make) => update((all) => {
      const entry = make(all);
      return { entry, entries: [...all, entry] };
    }),
  };
}
