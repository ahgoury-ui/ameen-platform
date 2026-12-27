/** What the parts of this module share: limits and errors. */
import { ErrorCodes, PlatformError, type ErrorCode, type TenantScope } from '@ameen/kernel';
import type { ReadReason } from './reading/refused.js';

export interface KnowledgeLimits {
  /** Characters of one document as it is given: a page with its markup, a file. */
  readonly maxDocumentCharacters: number;
  /** Bytes of a file that is not text, such as a PDF. */
  readonly maxFileBytes: number;
  /** Bytes read from an address. */
  readonly maxFetchBytes: number;
  readonly fetchTimeoutMs: number;
  /** Characters of the text that is taken from one document. */
  readonly maxSourceCharacters: number;
  readonly maxSourcePassages: number;
  /** Pages of one document that are read as pictures. Each takes some twenty seconds of a processor. */
  readonly maxScannedPages: number;
  /** For one tenant. */
  readonly maxSources: number;
  readonly maxTenantCharacters: number;
  /** Bytes of the files that are kept because pages of them were read as pictures, with those pages. */
  readonly maxTenantFileBytes: number;
  readonly maxAnswers: number;
  readonly maxAnswerCharacters: number;
  /** Different sets of labels among a tenant's sources: a search asks once for each it may see. */
  readonly maxAudiences: number;
  /** Characters of prepared text kept in memory by one process, for all tenants together. */
  readonly maxCachedCharacters: number;
}

export const DEFAULT_KNOWLEDGE_LIMITS: KnowledgeLimits = Object.freeze({
  maxDocumentCharacters: 2_000_000, maxFileBytes: 4 * 1024 * 1024, maxFetchBytes: 2 * 1024 * 1024, fetchTimeoutMs: 15_000, maxSourceCharacters: 300_000, maxSourcePassages: 2000, maxScannedPages: 20,
  maxSources: 200, maxTenantCharacters: 1_000_000, maxTenantFileBytes: 200 * 1024 * 1024, maxAnswers: 500, maxAnswerCharacters: 300_000, maxAudiences: 32, maxCachedCharacters: 20_000_000,
});

/** Why something was refused, as a word that a person's screen can explain. */
export type Reason =
  | ReadReason | 'type_refused' | 'reader_busy' | 'reader_unavailable'
  | 'quota_sources' | 'quota_characters' | 'quota_bytes' | 'quota_answers' | 'quota_audiences' | 'address_refused' | 'addresses_off' | 'field' | 'not_waiting' | 'withdrawn' | 'expired' | 'changed' | 'exists' | 'unknown_source'
  | 'figures_open' | 'source_not_in_use' | 'source_labels' | 'question_taken' | 'needs_tool' | 'http_status' | 'unknown';

export function refusal(reason: Reason, detail: string, code: ErrorCode = ErrorCodes.VALIDATION_FAILED): PlatformError {
  return new PlatformError(code, `knowledge: ${detail}`, { details: { reason, detail } });
}

/** Whether a model may be called for a tenant now: not in safe mode, not when stopped. Asked before every call, whoever caused it. */
export type MayCallModel = (scope: TenantScope) => Promise<boolean>;

/** Which words stand for the same with a tenant: what its packs and its own changes over them say, each group a list of words or phrases. */
export type WordsOf = (scope: TenantScope) => Promise<readonly (readonly string[])[]>;

export { Pace, giveWayNow, type GiveWay } from './pace.js';
