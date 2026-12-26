import type { JsonValue, PackRegistryPort, TenantScope } from './kernel.js';

export type Synonyms = readonly (readonly string[])[];

/**
 * Which words ask for the same thing with a tenant: what its packs say and what the tenant added,
 * read each time as they are in force. The same content is the same list. A tenant whose packs
 * cannot be served has none.
 */
export function synonymsOf(registry: Pick<PackRegistryPort, 'section'>): (scope: TenantScope) => Promise<Synonyms> {
  const known = new WeakMap<object, Synonyms>();
  return async (scope) => {
    const section = await registry.section<JsonValue>(scope, 'synonyms').catch(() => undefined);
    if (!section) return [];
    let found = known.get(section);
    if (!found) known.set(section, (found = (section.content as unknown as readonly { readonly words: readonly string[] }[]).map(({ words }) => words)));
    return found;
  };
}
