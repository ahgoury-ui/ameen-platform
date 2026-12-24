/**
 * Carrying out a data-subject request against the places that hold data about the person: the
 * sources other packages supply, and the requests register itself.
 */
import { canonicalJson, type CryptoRegistry, type JsonObject, type JsonValue, type TenantScope } from '@ameen/kernel';

/** Where personal data about someone may be held. Trust supplies consent records, the ledger and its own requests; other packages add theirs. */
export interface DataSubjectSource {
  readonly name: string;
  /** Everything held about the person, as JSON. */
  collect(scope: TenantScope, subjectId: string): Promise<JsonValue>;
  /** Erases what may be erased and returns how many items went. Absent when the source keeps its data. */
  erase?(scope: TenantScope, subjectId: string): Promise<number>;
  /** Why this source keeps data that an erasure asks for; stated in the outcome. */
  readonly retainedBecause?: string;
}

/** What was done, by source name: a digest of what was handed over, or how much was erased, or how much is kept and why. */
export type SourceOutcomes = Record<string, JsonObject>;

const asJson = (value: object): JsonObject => value as unknown as JsonObject;

/** How many items a source reported: the entries of a list or of an object, otherwise one thing or none. */
function countOf(held: JsonValue): number {
  if (Array.isArray(held)) return held.length;
  if (held === null) return 0;
  return typeof held === 'object' ? Object.keys(held).length : 1;
}

/** For access and portability: what each source holds, and a digest of it for the record. */
export async function collectFrom(sources: readonly DataSubjectSource[], crypto: CryptoRegistry, scope: TenantScope, subjectId: string): Promise<{ sources: SourceOutcomes; data: Record<string, JsonValue> }> {
  const outcomes: SourceOutcomes = {};
  const data: Record<string, JsonValue> = {};
  for (const source of sources) {
    const held = await source.collect(scope, subjectId);
    data[source.name] = held;
    outcomes[source.name] = { digest: asJson(crypto.hash('sha-256', canonicalJson(held))) };
  }
  return { sources: outcomes, data };
}

/**
 * For erasure. `before` is what earlier attempts at this request already erased, by source;
 * `progress` is told the new total as soon as a source has erased something, so that an attempt
 * that fails at a later source does not lose the count. A source that keeps its data states how
 * much it holds and why.
 */
export async function eraseFrom(
  sources: readonly DataSubjectSource[],
  scope: TenantScope,
  subjectId: string,
  before: Readonly<Record<string, number>>,
  progress: (source: string, total: number) => Promise<void>,
): Promise<SourceOutcomes> {
  const outcomes: SourceOutcomes = {};
  for (const source of sources) {
    if (!source.erase) {
      const held = countOf(await source.collect(scope, subjectId));
      outcomes[source.name] = { erased: 0, held, retained: source.retainedBecause ?? 'this source keeps its records' };
      continue;
    }
    const erased = await source.erase(scope, subjectId);
    const total = (before[source.name] ?? 0) + erased;
    if (erased > 0) await progress(source.name, total);
    outcomes[source.name] = { erased: total };
  }
  return outcomes;
}
