import type { IsoTimestamp } from '../contracts/common.js';
import type { JsonValue } from '../json.js';
import type { TenantScope } from '../tenant/scope.js';

/** Where personal data about someone may be held. The package that holds it supplies the source; the server registers it with trust. */
export interface DataSubjectSource {
  readonly name: string;
  /** Everything held about the person, as JSON. Nothing in it lets its reader act for the person. */
  collect(scope: TenantScope, subjectId: string): Promise<JsonValue>;
  /** Erases what may be erased and returns how many items went. Absent when the source keeps its data. */
  erase?(scope: TenantScope, subjectId: string): Promise<number>;
  /** Why this source keeps data that an erasure asks for; stated in the outcome. */
  readonly retainedBecause?: string;
}

/** Something that holds data with a lifetime, which a tenant's retention schedule can name. */
export interface RetentionTarget {
  readonly name: string;
  /** Removes what is older than `before` and returns how many items went. Must be safe to repeat. */
  purge(scope: TenantScope, before: IsoTimestamp): Promise<number>;
}

/**
 * Keeps work that is under way from undoing an erasure. Whoever is going to keep something about a
 * person asks for a stamp when the work begins, writes, and then asks whether the stamp still
 * holds. If it does not, an erasure began in between: it may have looked before the write, so the
 * writer takes its own write back. If it does, the write came first and the erasure finds it.
 */
export interface ErasurePort {
  /** Rejects with `conflict` while an erasure of the person runs. */
  stamp(scope: TenantScope, subjectId: string): Promise<string>;
  /** Rejects with `conflict` when an erasure of the person began since the stamp was given. */
  holds(scope: TenantScope, subjectId: string, stamp: string): Promise<void>;
}
