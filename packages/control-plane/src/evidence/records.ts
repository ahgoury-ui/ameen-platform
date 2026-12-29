/** The records of a period, as they leave the platform: whole in their order and their digests, without what tells whom they are about. */
import { ErrorCodes, PlatformError, type JsonObject, type JsonValue, type TenantScope } from '@ameen/kernel';
import type { AuditLedger, LedgerRecord } from '@ameen/trust';
import { MASKED, maskAnswer } from '../mask.js';

const PAGE = 500;

export interface Span {
  /** The numbers of the first record and the last. The last is below the first where there is none. */
  readonly first: number;
  readonly last: number;
  /** The first record there is, when it is later than the moment that was asked for. `removed`: there were earlier ones, and the schedule of the tenant took them away. */
  readonly began?: { readonly at: string; readonly removed: boolean };
}

/** The records written from one moment up to another. The time of a record is the ledger's own, and only grows but for the difference between the clocks of nodes. */
export async function spanOf(ledger: Pick<AuditLedger, 'read'>, scope: TenantScope, from: number, until: number): Promise<Span> {
  const { bounds: { firstRetained, last } } = await ledger.read(scope, { limit: 1 });
  /** The number of the first record that was not written before a moment. */
  const since = async (moment: number): Promise<number> => {
    let [low, high] = [firstRetained, last + 1];
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      const [record] = (await ledger.read(scope, { afterSequence: middle - 1, limit: 1 })).records;
      if (record && Date.parse(record.recordedAt) < moment) low = middle + 1;
      else high = middle;
    }
    return low;
  };
  const [oldest] = (await ledger.read(scope, { limit: 1 })).records;
  const began = oldest !== undefined && Date.parse(oldest.recordedAt) >= from ? { began: { at: oldest.recordedAt, removed: oldest.sequence > 1 } } : {};
  return { first: await since(from), last: (await since(until)) - 1, ...began };
}

/** The name the ledger has for a person is the same in every record. In a file that leaves the platform it would tell what one person did. */
function withoutPersons(value: JsonValue): JsonValue {
  if (Array.isArray(value)) return value.map((item) => withoutPersons(item as JsonValue));
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, key === 'person' && item !== null ? MASKED : withoutPersons(item as JsonValue)]));
}

/** What anything looks like in a pack: as an auditor sees it in the console, and without the names of persons the ledger has. */
export const forPack = (value: unknown): JsonValue => withoutPersons(maskAnswer(JSON.parse(JSON.stringify(value)) as JsonValue));

/** What a record counts as: an entry by its type, a receipt and a checkpoint by their kind. */
export const typeOf = ({ kind, body }: Pick<LedgerRecord, 'kind' | 'body'>): string => (kind === 'entry' ? String(body['type']) : kind);

export async function* recordsOf(ledger: Pick<AuditLedger, 'read'>, scope: TenantScope, { first, last }: Span, seen: (type: string) => void): AsyncGenerator<JsonObject> {
  for (let next = first; next <= last; ) {
    const { records } = await ledger.read(scope, { afterSequence: next - 1, limit: Math.min(PAGE, last - next + 1) });
    for (const { sequence, previous, hash, recordedAt, kind, body } of records) {
      if (sequence !== next) break;
      seen(typeOf({ kind, body }));
      yield { sequence, previous, hash, recordedAt, kind, body: forPack(body) } as unknown as JsonObject;
      next += 1;
    }
    if (records[0]?.sequence !== undefined && next > records[0].sequence) continue;
    throw new PlatformError(ErrorCodes.CONFLICT, 'control plane: records of the period were removed while they were read; ask again');
  }
}
