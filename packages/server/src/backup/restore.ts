/**
 * Loads a backup into a new database and looks at it as the server will: the ledger of the platform
 * and of every tenant is verified, and every document is read. Only then can a server start on it.
 * After a failure the place is as empty as it was. Decision 0101.
 */
import { ErrorCodes, PlatformError, isPlatformError, isoTimestamp, platformScope, systemClock, tenantScope, type TenantScope } from '@ameen/kernel';
import { PostgresStore, SqliteStore, openCopyTarget, type CopyPlace, type CopyTarget, type KeysState, type SealingOptions, type StoreAdapter } from '@ameen/store';
import { LEDGER_STREAM, createTrust, type LedgerSigner, type Trust } from '@ameen/trust';
import { RESERVED_TENANT, createPlatformLog } from '../platform-log.js';
import { readCopy, type CopyHeader, type Counts } from './copy-file.js';

export interface RestoreOptions {
  readonly file: string;
  readonly key: Uint8Array;
  /** PostgreSQL: with the owner role. */
  readonly into: CopyPlace;
  /** PostgreSQL: the connection string of the server's own role, which looks at what was loaded. */
  readonly serviceUrl?: string;
  /** The key the server will have. What an unknown key signed is damage. */
  readonly signer: LedgerSigner;
  /** Ledgers, such as `tenant/demo-shop`, whose damage was looked at and is accepted: it stays visible, and the server goes on refusing that tenant until the ledger is recovered. */
  readonly acceptDamage?: readonly string[];
  /** How the server seals what it stores: without it a sealed copy cannot be looked at. */
  readonly sealing?: SealingOptions;
}

export interface RestoreDone {
  readonly takenAt: string;
  readonly counts: Counts;
  readonly ledgers: readonly { readonly ledger: string; readonly records: number }[];
  readonly documents: number;
  /** What was found and accepted. */
  readonly damage: readonly string[];
  /** Tenants that were being erased when the copy was made. The erasure is to be made again. */
  readonly erasing: readonly string[];
  /** Tenants whose key is not there, which was accepted: nothing of them was read or can be. One that was erased after the copy was made is to be erased again. */
  readonly unreadable: readonly string[];
  /** Those of them whose key is there and is another: that of a tenant made later under the same id, if the keys are those of this deployment. */
  readonly replaced: readonly string[];
}

const PLATFORM_LEDGER = 'platform';

export async function restoreBackup(options: RestoreOptions): Promise<RestoreDone> {
  let target: CopyTarget | undefined;
  const owners = new Set<string>();
  let places: ReadonlyMap<string, number> = new Map();
  try {
    const { header, counts } = await readCopy(options.file, options.key, {
      header: async (found: CopyHeader) => {
        places = new Map(found.tables.map(({ name, columns }) => [name, columns.indexOf('tenant_id')]));
        target = await openCopyTarget(options.into, found);
      },
      rows: async (table, rows) => {
        const place = places.get(table) ?? -1;
        if (place >= 0) for (const row of rows) owners.add(String(row[place]));
        await target?.write(table, rows);
      },
    });
    if (!target) throw new PlatformError(ErrorCodes.INTEGRITY_FAILED, 'the backup holds nothing');
    await target.loaded();
    const looked = await lookThrough(options, target, header, owners);
    await target.publish();
    return { takenAt: header.takenAt, counts, ...looked };
  } catch (error) {
    await target?.discard();
    throw error;
  }
}

function openStore({ into, serviceUrl, sealing }: RestoreOptions, target: CopyTarget): StoreAdapter {
  // Nothing is to be swept away while it is looked at. What is written meanwhile is brought to the disk by `publish`.
  const quiet = { sweepMs: 24 * 60 * 60_000, ...(sealing ? { sealing } : {}) };
  if (into.kind === 'sqlite') return new SqliteStore({ ...quiet, path: target.path ?? into.path, durable: false });
  if (serviceUrl === undefined) throw new PlatformError(ErrorCodes.VALIDATION_FAILED, 'the connection string of the server is needed to look at what was restored');
  return new PostgresStore({ ...quiet, url: serviceUrl });
}

type Looked = Omit<RestoreDone, 'takenAt' | 'counts'>;

async function lookThrough(options: RestoreOptions, target: CopyTarget, { takenAt }: CopyHeader, owners: ReadonlySet<string>): Promise<Looked> {
  const store = openStore(options, target);
  try {
    const trust = createTrust({ storage: store.storage, signer: options.signer, platformLog: createPlatformLog(store.storage), platformTenant: RESERVED_TENANT });
    const ledgers: { ledger: string; records: number }[] = [];
    const [damage, erasing, unreadable, replaced, found]: [string[], string[], string[], string[], Set<string>] = [[], [], [], [], new Set()];
    const verify = async (scope: Parameters<Trust['ledger']['verify']>[0], ledger: string): Promise<void> => {
      const { records, findings } = await trust.ledger.verify(scope).catch(closedLedger(store, ledger === PLATFORM_LEDGER ? undefined : tenantScope(ledger.slice('tenant/'.length))));
      // A ledger of which a record does not open was not counted: it is among the damage, not among those that were looked at.
      if (records !== undefined) ledgers.push({ ledger, records });
      if (findings.length > 0) found.add(ledger);
      damage.push(...findings.map(({ code, sequence, detail }) => `${ledger}: ${code}${sequence === undefined ? '' : ` at record ${sequence}`}: ${detail}`));
    };
    await verify(platformScope(), PLATFORM_LEDGER);
    let documents = 0;
    const strangers = new Set(owners);
    strangers.delete(RESERVED_TENANT);
    const look = async (id: string): Promise<void> => {
      const scope = tenantScope(id);
      const ledger = `tenant/${id}`;
      const keys = (await store.keys?.state(scope)) ?? 'open';
      if (keys !== 'open') {
        // What the tenant holds does not open, whatever the reason: nothing of it is read, and that is said of this tenant, not passed over and not held against the others.
        found.add(ledger);
        unreadable.push(id);
        if (keys === 'other') replaced.push(id);
        damage.push(`${ledger}: ${CLOSED[keys].replaceAll('<ledger>', ledger)}`);
        return;
      }
      await verify(scope, ledger);
      const read = await readDocuments(store, scope);
      documents += read.whole;
      if (read.damaged.length > 0) found.add(ledger);
      damage.push(...read.damaged.map((key) => `${ledger}: the file ${key} is not what was stored`));
    };
    for await (const id of tenantsOf(store)) {
      strangers.delete(id);
      if (target.erasing.has(id)) erasing.push(id);
      else await look(id);
    }
    // A tenant leaves the list last, when nothing of it is left: whoever is missing there was taken out by hand.
    for (const id of [...strangers].sort()) {
      found.add(`tenant/${id}`);
      damage.push(`tenant/${id}: there are rows of it, and it is not in the list of tenants`);
      await look(id);
    }
    const refused = [...found].filter((ledger) => !options.acceptDamage?.includes(ledger));
    if (refused.length > 0) throw new PlatformError(ErrorCodes.INTEGRITY_FAILED, `what the backup holds is damaged; nothing was restored:\n${damage.join('\n')}`);
    if (!found.has(PLATFORM_LEDGER)) await noteRestore(trust, { takenAt, tenants: ledgers.length - 1, accepted: [...found] });
    return { ledgers, documents, damage, erasing, unreadable, replaced };
  } finally {
    await store.platform.close(platformScope());
  }
}

const closed = (error: unknown): error is PlatformError => isPlatformError(error) && (error.code === ErrorCodes.INTEGRITY_FAILED || error.code === ErrorCodes.CREDENTIAL_MISSING);

/**
 * A ledger that cannot be checked because something stored for it does not open, or is not what the platform stored, is damage of
 * that ledger, with the record where that can be found, and not an end of the restore for everybody. A store or a key service that
 * does not answer is no damage, and stays an error.
 */
function closedLedger(store: StoreAdapter, tenant: TenantScope | undefined): (error: unknown) => Promise<{ readonly records: undefined; readonly findings: readonly { readonly code: string; readonly sequence?: number; readonly detail: string }[] }> {
  return async (error) => {
    if (!closed(error)) throw error;
    const first = tenant && (await firstClosed(store, tenant));
    const where = first?.after === undefined ? '' : `; the first record that does not open comes after record ${first.after}, and its number cannot be told, because records are missing before it or the one behind it does not open either`;
    // The platform's own ledger has no key state of its own to be asked for: the reason may be the same as for a tenant whose key is not the right one.
    const place = tenant ? '' : '. If the place where the keys are kept, or the key they are wrapped under, is not the one this copy belongs to, this is what it looks like: put the right one there, and do not accept';
    const detail = `what is stored does not open, or is not what the platform stored (${error.message})${where}; the ledger could not be checked, and cannot be recovered by the operators. Damage among its last records stops whoever it belongs to; damage further back does not, and the ledger then goes on without a check${place}`;
    return { records: undefined, findings: [{ code: 'unreadable', ...(first?.sequence === undefined ? {} : { sequence: first.sequence }), detail }] };
  };
}

/**
 * The first record of a tenant's ledger that the store does not give out: its number where that is certain, and otherwise the last
 * record before it that opens. It begins at the first record the store still holds, so a ledger whose front was purged is not
 * counted from 1, and a number is given only when the record behind it begins right after it: a gap would make it a guess.
 */
export async function firstClosed({ storage: { events } }: Pick<StoreAdapter, 'storage'>, scope: TenantScope): Promise<{ readonly sequence?: number; readonly after?: number } | undefined> {
  let after = (await events.bounds(scope, LEDGER_STREAM)).firstRetained - 1;
  const opens = (from: number, limit: number): Promise<readonly { readonly sequence: number }[] | undefined> =>
    events.read(scope, LEDGER_STREAM, { afterSequence: from, limit }).catch((error: unknown) => {
      if (!closed(error)) throw error;
      return undefined;
    });
  for (let limit = 500; ; ) {
    const page = await opens(after, limit);
    if (page?.length === 0) return undefined;
    if (page) after = page.at(-1)?.sequence ?? after + page.length;
    // Somewhere in these: one by one from here.
    else if (limit > 1) limit = 1;
    // The record behind `after` does not open. It is the next number exactly when what follows that number can be read without it.
    else return (await opens(after + 1, 1)) ? { sequence: after + 1 } : { after };
  }
}

/** Why nothing of a tenant in the copy can be read, and what to do about it. */
const CLOSED: Readonly<Record<Exclude<KeysState, 'open'>, string>> = {
  gone: 'the key of this tenant is not there, so nothing of it can be read. If it was erased after this copy was made, that is as it should be: restore with --accept-damage <ledger> and erase it again. If not, the place where the keys of the tenants are kept is not the one this copy belongs to',
  other: 'a key of this tenant is there and does not open what the copy holds of it, so nothing of it can be read. Either the tenant was erased after this copy was made and made again under the same id, and the key is that of the later tenant; or the keys of the tenants, or the key they are wrapped under, are not those this copy belongs to. For a tenant that was made again: restore with --accept-damage <ledger>. Erasing it afterwards removes what came back and DESTROYS THE KEY THAT IS THERE, the one of the later tenant: do that only when the later tenant is not wanted any more. Nothing it stored can be read from then on, in no database and no copy, and the platform cannot read an archive back in: only its configuration comes back, from a bundle. If the later tenant is wanted, this copy is the wrong one for it: restore one that was made after it was made again',
  broken: 'the list of the keys of this tenant is not there or cannot be read as one, while it holds sealed rows, so nothing of it can be read. Somebody changed the copy or the database it was made of. Restore with --accept-damage <ledger> only when the rest is wanted without it',
};

/** Whoever reads the ledger later must see that what happened between the copy and this record is missing, and why. */
async function noteRestore(trust: Trust, data: { readonly takenAt: string; readonly tenants: number; readonly accepted: readonly string[] }): Promise<void> {
  await trust.ledger.appendPlatform(platformScope(), { type: 'store.restored', actor: { kind: 'system', id: 'restore' }, subject: 'store', data, occurredAt: isoTimestamp(systemClock) });
}

async function* tenantsOf({ platform }: StoreAdapter): AsyncGenerator<string> {
  let cursor: string | undefined;
  do {
    const page = await platform.tenants.list(platformScope(), cursor === undefined ? {} : { cursor });
    for (const { id } of page.items) yield id;
    cursor = page.cursor;
  } while (cursor !== undefined);
}

/** Reads every stored file of a tenant. The store holds each against the digest it was stored with. */
async function readDocuments({ storage: { blobs } }: StoreAdapter, scope: TenantScope): Promise<{ readonly whole: number; readonly damaged: readonly string[] }> {
  let [whole, cursor]: [number, string | undefined] = [0, undefined];
  const damaged: string[] = [];
  do {
    const page: Awaited<ReturnType<typeof blobs.list>> = await blobs.list(scope, cursor === undefined ? {} : { cursor });
    for (const { key } of page.items) {
      try {
        await blobs.get(scope, key);
        whole += 1;
      } catch (error) {
        if (!closed(error)) throw error;
        damaged.push(key);
      }
    }
    cursor = page.cursor;
  } while (cursor !== undefined);
  return { whole, damaged };
}
