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

/** What a line says that stands for numbers without a record. */
const NO_RECORD = 'the ledger holds no record with these numbers, its schedule did not remove them, and its own check holds: a recovery accepted their loss, see integrity.json. Only the exported ledger shows it';
/** A record that is gone and that no recovery accepted: the ledger is damaged, and no pack says of it that numbers are merely missing. */
const DAMAGED = 'control plane: the ledger holds no record with numbers of the period and its own check does not hold: no recovery accepted that. A pack is made once the damage was looked at and a recovery decided';


/**
 * The records of a span, in their order. Numbers that hold no record are named in a line of their own
 * (`missing`), which the offline check of a pack knows, where the ledger still keeps what is older than they and
 * the ledger's own check holds (`holds`, asked once and only when numbers are missing): then a recovery accepted that
 * they are lost. Where the check does not hold, a row was taken away and nobody accepted it: the pack is refused
 * (`integrity_failed`). Where the ledger no longer keeps what is older, the schedule took records away meanwhile.
 */
export async function* recordsOf(ledger: Pick<AuditLedger, 'read'>, scope: TenantScope, { first, last }: Span, seen: (type: string) => void, holds: () => Promise<boolean>): AsyncGenerator<JsonObject> {
  let accepted: boolean | undefined;
  for (let next = first; next <= last; ) {
    const { records, bounds } = await ledger.read(scope, { afterSequence: next - 1, limit: Math.min(PAGE, last - next + 1) });
    const head = records[0]?.sequence;
    if (head !== next) {
      if (bounds.firstRetained > next) throw new PlatformError(ErrorCodes.CONFLICT, 'control plane: records of the period were removed while they were read; ask again');
      if (!(accepted ??= await holds())) throw new PlatformError(ErrorCodes.INTEGRITY_FAILED, DAMAGED);
      const through = Math.min(last, (head ?? last + 1) - 1);
      yield { missing: { from: next, through }, why: NO_RECORD };
      next = through + 1;
      continue;
    }
    for (const { sequence, previous, hash, recordedAt, kind, body } of records) {
      if (sequence !== next) break;
      seen(typeOf({ kind, body }));
      yield { sequence, previous, hash, recordedAt, kind, body: forPack(body) } as unknown as JsonObject;
      next += 1;
    }
  }
}
