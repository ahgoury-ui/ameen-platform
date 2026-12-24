/** What trust itself holds about a person, and what it keeps for a limited time: the built-in sources and targets. */
import { cryptoRegistry, tenantIdOf, type CryptoRegistry, type JsonObject, type JsonValue, type StoragePort, type TenantScope } from '@ameen/kernel';
import { subjectDigest, type ConsentRegister } from './consent.js';
import { isPlainRecord, sameDigest, type LedgerRecord } from './format.js';
import type { AuditLedger } from './ledger.js';
import type { DataSubjectRequests, DataSubjectSource } from './requests.js';
import type { RetentionTarget } from './retention.js';

const PAGE = 500;

function names(value: unknown, subjectId: string): boolean {
  if (!isPlainRecord(value)) return false;
  const behalf = value['onBehalfOf'];
  return value['id'] === subjectId || (isPlainRecord(behalf) && behalf['id'] === subjectId);
}

/** Whether a record is about the person: as its actor, or by the digest consent entries carry. */
function concerns(record: LedgerRecord, subjectId: string, digest: ReturnType<typeof subjectDigest>): boolean {
  if (names(record.body['actor'], subjectId)) return true;
  const person = isPlainRecord(record.body['data']) ? record.body['data']['person'] : undefined;
  return isPlainRecord(person) && typeof person['alg'] === 'string' && typeof person['value'] === 'string' && sameDigest(person as never, digest);
}

/**
 * The ledger as a source. It answers an access request with the records about the person. It does
 * not erase: records are evidence and leave with the retention schedule, and a chain that was
 * rewritten for one person would prove nothing for anyone.
 */
export function ledgerSource(ledger: AuditLedger, crypto: CryptoRegistry = cryptoRegistry): DataSubjectSource {
  return {
    name: 'ledger',
    retainedBecause: 'ledger records are evidence; they are removed by the retention schedule, not singly',
    async collect(scope: TenantScope, subjectId: string): Promise<JsonValue> {
      const digest = subjectDigest(crypto, tenantIdOf(scope), subjectId);
      const found: JsonObject[] = [];
      let after = 0;
      for (;;) {
        const { records } = await ledger.read(scope, { afterSequence: after, limit: PAGE });
        const end = records.at(-1);
        if (!end) break;
        for (const record of records) {
          if (concerns(record, subjectId, digest)) found.push({ sequence: record.sequence, recordedAt: record.recordedAt, kind: record.kind, body: record.body });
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
