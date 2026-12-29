/** What trust itself holds about a person, and what it keeps for a limited time: the built-in sources and targets. */
import { cryptoRegistry, type CryptoRegistry, type DataSubjectSource, type JsonObject, type JsonValue, type RetentionTarget, type StoragePort, type TenantScope } from '@ameen/kernel';
import type { ConsentRegister } from './consent.js';
import { isPlainRecord, type LedgerRecord } from './format.js';
import type { AuditLedger } from './ledger.js';
import { personNames, type PersonDigest, type PersonNames } from './persons.js';
import type { DataSubjectRequests } from './requests.js';

/** The turns that are known to be a person's, by their ids. Entries about a turn name no person. */
export type TurnsOf = (scope: TenantScope, subjectId: string) => Promise<readonly string[]>;

const PAGE = 500;

/** Whether an actor is the person, or acts for them: by identifier (receipts, entries of other packages) or by pseudonym (trust's own entries). */
function names(value: unknown, ids: readonly string[]): boolean {
  if (!isPlainRecord(value)) return false;
  const behalf = value['onBehalfOf'];
  return ids.includes(value['id'] as string) || (isPlainRecord(behalf) && ids.includes(behalf['id'] as string));
}

/** Whether a record is about the person: as its actor, by the digest consent entries carry, or by a turn of theirs. */
function concerns(record: LedgerRecord, ids: readonly string[], digests: readonly PersonDigest[], turns: ReadonlySet<unknown>): boolean {
  if (names(record.body['actor'], ids)) return true;
  const data = isPlainRecord(record.body['data']) ? record.body['data'] : {};
  if (turns.has(data['requestId'])) return true;
  const { person } = data;
  return isPlainRecord(person) && digests.some(({ alg, value }) => person['alg'] === alg && person['value'] === value);
}

/**
 * The ledger as a source. It answers an access request with the records about the person. It does
 * not erase: records are evidence and leave with the retention schedule, and a chain that was
 * rewritten for one person would prove nothing for anyone.
 */
export function ledgerSource(ledger: AuditLedger, crypto: CryptoRegistry = cryptoRegistry, turnsOf: TurnsOf = async () => [], persons: PersonNames = personNames(crypto)): DataSubjectSource {
  return {
    name: 'ledger',
    retainedBecause: 'ledger records are evidence; they are removed by the retention schedule, not singly',
    async collect(scope: TenantScope, subjectId: string): Promise<JsonValue> {
      // By the name of now and by the one of before it was keyed: older records stay findable.
      const { ids, digests } = await persons.known(scope, subjectId);
      const turns = new Set<unknown>(await turnsOf(scope, subjectId));
      const found: JsonObject[] = [];
      let after = 0;
      for (;;) {
        const { records } = await ledger.read(scope, { afterSequence: after, limit: PAGE });
        const end = records.at(-1);
        if (!end) break;
        for (const record of records) {
          if (concerns(record, ids, digests, turns)) found.push({ sequence: record.sequence, recordedAt: record.recordedAt, kind: record.kind, body: record.body });
        }
        after = end.sequence;
      }
      return found;
    },
  };
}

export function consentSource(consent: ConsentRegister): DataSubjectSource {
  return {
    name: 'consent',
    collect: async (scope, subjectId) => (await consent.recordsOf(scope, subjectId)) as unknown as JsonValue,
    erase: (scope, subjectId) => consent.eraseSubject(scope, subjectId),
  };
}

/** The targets trust supplies, in the order they must run: the ledger last. */
export function builtInTargets(parts: { storage: StoragePort; ledger: AuditLedger; consent: ConsentRegister; requests: DataSubjectRequests }): RetentionTarget[] {
  const { storage, ledger, consent, requests } = parts;
  return [
    { name: 'consent', purge: (scope, before) => consent.purgeWithdrawn(scope, before) },
    { name: 'requests', purge: (scope, before) => requests.purgeClosed(scope, before) },
    { name: 'jobs', purge: (scope, before) => storage.jobs.purge(scope, { createdBefore: before }) },
    { name: 'ledger', purge: async (scope, before) => (await ledger.purge(scope, { before })).removed },
  ];
}
