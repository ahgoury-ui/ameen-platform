/** What the parts of this module share: limits, errors, and a way to let other work run. */
import { ErrorCodes, PlatformError, type ErrorCode, type TenantScope } from '@ameen/kernel';

export interface KnowledgeLimits {
  /** Characters of one document as it is given: a page with its markup, a file. */
  readonly maxDocumentCharacters: number;
  /** Bytes read from an address. */
  readonly maxFetchBytes: number;
  readonly fetchTimeoutMs: number;
  /** Characters of the text that is taken from one document. */
  readonly maxSourceCharacters: number;
  readonly maxSourcePassages: number;
  /** For one tenant. */
  readonly maxSources: number;
  readonly maxTenantCharacters: number;
  readonly maxAnswers: number;
  readonly maxAnswerCharacters: number;
  /** Different sets of labels among a tenant's sources: a search asks once for each it may see. */
  readonly maxAudiences: number;
  /** Characters of prepared text kept in memory by one process, for all tenants together. */
  readonly maxCachedCharacters: number;
}

export const DEFAULT_KNOWLEDGE_LIMITS: KnowledgeLimits = Object.freeze({
  maxDocumentCharacters: 2_000_000, maxFetchBytes: 2 * 1024 * 1024, fetchTimeoutMs: 15_000, maxSourceCharacters: 300_000, maxSourcePassages: 2000,
  maxSources: 200, maxTenantCharacters: 1_000_000, maxAnswers: 500, maxAnswerCharacters: 300_000, maxAudiences: 32, maxCachedCharacters: 20_000_000,
});

/** Why something was refused, as a word that a person's screen can explain. */
export type Reason =
  | 'format_unsupported' | 'type_refused' | 'encoding_unknown' | 'encoding_broken' | 'too_large' | 'too_deep' | 'malformed' | 'no_text' | 'too_many_passages'
  | 'quota_sources' | 'quota_characters' | 'quota_answers' | 'quota_audiences' | 'address_refused' | 'addresses_off' | 'field' | 'not_waiting' | 'withdrawn' | 'expired' | 'changed' | 'exists' | 'unknown_source'
  | 'source_not_in_use' | 'source_labels' | 'question_taken' | 'needs_tool' | 'http_status' | 'unknown';

export function refusal(reason: Reason, detail: string, code: ErrorCode = ErrorCodes.VALIDATION_FAILED): PlatformError {
  return new PlatformError(code, `knowledge: ${detail}`, { details: { reason, detail } });
}

/** Whether a model may be called for a tenant now: not in safe mode, not when stopped. Asked before every call, whoever caused it. */
export type MayCallModel = (scope: TenantScope) => Promise<boolean>;

/** Which words stand for the same with a tenant: what its packs and its own changes over them say, each group a list of words or phrases. */
export type WordsOf = (scope: TenantScope) => Promise<readonly (readonly string[])[]>;

/** Lets everything else that waits in this process run first. */
export type GiveWay = () => Promise<void>;
export const giveWayNow: GiveWay = () => new Promise((resolve) => setImmediate(resolve));

const BETWEEN_PAUSES = 32_768;

/** Gives way after every so many characters of work, so that one document does not hold up other tenants. */
export class Pace {
  #done = 0;
  constructor(private readonly giveWay: GiveWay = giveWayNow) {}

  /** Whether it is time to give way. Counted without waiting, so that a loop pays for a promise only then. */
  due(characters: number): boolean {
    this.#done += characters;
    return this.#done >= BETWEEN_PAUSES;
  }

  async rest(): Promise<void> {
    this.#done = 0;
    await this.giveWay();
  }
}
