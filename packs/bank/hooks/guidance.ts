/**
 * Questions about Sharia. This code never rules on anything. A general question is answered with
 * the text of `data/sharia-guidance.json`, which says it is demonstration content; a personal or a
 * new question, and every one that no text covers, is referred to a specialist.
 */
import type { JsonObject, JsonValue } from '@ameen/kernel';
import type { PackHook } from '@ameen/packs';
import { check, listOf, matcher, rows, table, textOf, type Tables, type Text } from './tables.js';

interface Topic {
  readonly id: string;
  readonly match: readonly string[];
  readonly text: Text;
}
interface Structure {
  readonly id: string;
  readonly name: string;
  readonly match: readonly string[];
  readonly structure: string;
  readonly text: Text;
}

export function guidanceHooks(tables: Tables): Readonly<Record<string, PackHook>> {
  const data = table(tables, 'sharia-guidance');
  const { disclaimer, referral } = data as unknown as { disclaimer: Text; referral: Text };
  check(typeof disclaimer?.['en'] === 'string' && typeof referral?.['en'] === 'string', 'sharia-guidance has no disclaimer or no referral');
  const isPersonal = matcher(data['referWhen'] as unknown as readonly string[], 'referWhen');
  const topics = rows<Topic>(data['topics'], 'topics').map((topic) => ({ topic, hit: matcher(topic.match, topic.id) }));
  const structures = rows<Structure>(table(tables, 'product-structures')['products'], 'product-structures').map((product) => ({ product, hit: matcher(product.match, product.id) }));
  const refer = (): JsonObject => ({ status: 'referred', text: referral, disclaimer });
  const about = ({ name, structure, text }: Structure): JsonObject => ({ name, structure, text });

  return {
    guidance: async (_scope, { args }) => {
      const question = textOf(args, 'question');
      const found = isPersonal(question) ? undefined : topics.find(({ hit }) => hit(question))?.topic;
      return found ? { status: 'general_information', topic: found.id, text: found.text, disclaimer } : refer();
    },
    // An opinion on somebody's own case comes from a person, always.
    'specialist-referral': async () => refer(),
    'product-structure': async (_scope, { args }) => {
      const question = textOf(args, 'product');
      const holdings = listOf(args, 'holdings').slice(0, 8).map((label): JsonValue => {
        const known = structures.find(({ hit }) => hit(label))?.product;
        return known ? about(known) : { name: label, structure: 'unknown' };
      });
      const found = isPersonal(question) ? undefined : structures.find(({ hit }) => hit(question))?.product;
      if (!found && holdings.length === 0) return refer();
      return { status: 'general_information', ...(found ? { product: about(found) } : {}), ...(holdings.length > 0 ? { holdings } : {}), text: data['structureNote'] as JsonValue, disclaimer };
    },
    'product-structures': async () => ({ products: structures.map(({ product }) => about(product)), disclaimer }),
  };
}
