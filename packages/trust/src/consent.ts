/**
 * Consent: versioned texts per purpose, and the record of who agreed to which version. Consent is
 * never a yes or no without a version: when the text in force changes, earlier consent is outdated.
 * Every change is recorded on the ledger before it takes effect; the ledger names a person only by
 * a digest of their identifier.
 */
import {
  ErrorCodes,
  PlatformError,
  canonicalJson,
  cryptoRegistry,
  isoTimestamp,
  systemClock,
  type ActorRef,
  type AuditLedgerPort,
  type Clock,
  type ConsentPort,
  type ConsentQuery,
  type ConsentStatus,
  type CryptoRegistry,
  type ErasurePort,
  type Digest,
  type IsoTimestamp,
  type JsonObject,
  type JsonValue,
  type LocalizedText,
  type Page,
  type StoragePort,
  type TenantScope,
} from '@ameen/kernel';
import { checkActor, checkName, checkText, checkTime, invalid } from './checks.js';
import { isPlainRecord } from './format.js';
import { personNames, type PersonNames } from './persons.js';

export const CONSENT_VERSIONS = 'trust.consent.versions';
export const CONSENT_RECORDS = 'trust.consent.records';
export const CONSENT_ACTIVE = 'trust.consent.active';

export type ConsentVersionStatus = 'draft' | 'active' | 'retired';

export interface ConsentVersion {
  readonly purpose: string;
  readonly version: string;
  /** The text shown to the person, per locale. */
  readonly texts: LocalizedText;
  /** Digest of the canonical JSON of `texts`: what the ledger records as the text agreed to. */
  readonly textHash: Digest;
  readonly status: ConsentVersionStatus;
  readonly createdBy: ActorRef;
  readonly createdAt: IsoTimestamp;
  readonly activatedAt?: IsoTimestamp;
  readonly retiredAt?: IsoTimestamp;
}

export interface ConsentRecord {
  readonly subjectId: string;
  readonly purpose: string;
  readonly version: string;
  readonly locale: string;
  readonly channel: string;
  readonly grantedAt: IsoTimestamp;
  readonly withdrawn: boolean;
  readonly withdrawnAt?: IsoTimestamp;
}

export interface ConsentGrant {
  readonly subjectId: string;
  readonly purpose: string;
  /** The version the person was shown. It must be the one in force. */
  readonly version: string;
  readonly locale: string;
  readonly channel: string;
  /** Who recorded it; the person themselves when absent. */
  readonly actor?: ActorRef;
}

export interface ConsentRegister extends ConsentPort {
  draftVersion(scope: TenantScope, input: { readonly purpose: string; readonly version: string; readonly texts: LocalizedText; readonly actor: ActorRef }): Promise<ConsentVersion>;
  /**
   * Puts a draft in force for its purpose; the version in force before is retired. With `replaces`
   * (`null`: none), only while that version is the one in force; `conflict` otherwise.
   */
  activateVersion(scope: TenantScope, input: { readonly purpose: string; readonly version: string; readonly actor: ActorRef; readonly replaces?: string | null }): Promise<ConsentVersion>;
  /** Every version of every purpose, in the order of their names. */
  versions(scope: TenantScope, options?: { readonly limit?: number; readonly cursor?: string }): Promise<Page<ConsentVersion>>;
  activeVersion(scope: TenantScope, purpose: string): Promise<ConsentVersion | undefined>;
  getVersion(scope: TenantScope, purpose: string, version: string): Promise<ConsentVersion | undefined>;
  grant(scope: TenantScope, grant: ConsentGrant): Promise<ConsentRecord>;
  /** Returns whether there was consent to withdraw. */
  withdraw(scope: TenantScope, input: ConsentQuery & { readonly actor?: ActorRef }): Promise<boolean>;
  /**
   * Resolves when consent is in force. Otherwise writes an audit record of the refusal and rejects
   * with `consent_missing`; it also rejects when the refusal cannot be recorded.
   */
  require(scope: TenantScope, query: ConsentQuery, actor: ActorRef): Promise<Extract<ConsentStatus, { granted: true }>>;
  recordsOf(scope: TenantScope, subjectId: string): Promise<readonly ConsentRecord[]>;
  /** Deletes every consent record of a person. Returns how many. */
  eraseSubject(scope: TenantScope, subjectId: string): Promise<number>;
  /** Deletes records of consent withdrawn before `before`. Returns how many. */
  purgeWithdrawn(scope: TenantScope, before: IsoTimestamp): Promise<number>;
}

export interface ConsentOptions {
  readonly storage: StoragePort;
  readonly ledger: AuditLedgerPort;
  readonly erasures: ErasurePort;
  readonly clock?: Clock;
  readonly crypto?: CryptoRegistry;
  /** How persons are named in entries. Default: by a plain digest. */
  readonly persons?: PersonNames;
}

const versionKey = (purpose: string, version: string): string => `${purpose}@${version}`;
const recordKey = (purpose: string, subjectId: string): string => `${purpose}|${subjectId}`;
const asJson = (value: object): JsonObject => value as unknown as JsonObject;
/** The person themselves. The ledger names them by digest in the entry's data, never here. */
const SELF: ActorRef = { kind: 'customer', id: 'self' };

function checkTexts(texts: LocalizedText): LocalizedText {
  if (!isPlainRecord(texts) || Object.keys(texts).length === 0) throw invalid('a consent version needs its text in at least one locale');
  for (const [locale, text] of Object.entries(texts)) {
    checkText(locale, 'locale', 35);
    if (typeof text !== 'string' || text.trim() === '') throw invalid(`the consent text for ${locale} is empty`);
  }
  return texts;
}

type Stored<T> = { readonly id: string; readonly version: number; readonly value: T };
type Pointer = { version: string; earlier?: string[] };

class Consents implements ConsentRegister {
  readonly #storage: StoragePort;
  readonly #ledger: AuditLedgerPort;
  readonly #erasures: ErasurePort;
  readonly #clock: Clock;
  readonly #crypto: CryptoRegistry;
  readonly #persons: PersonNames;

  constructor(options: ConsentOptions) {
    this.#storage = options.storage;
    this.#ledger = options.ledger;
    this.#erasures = options.erasures;
    this.#clock = options.clock ?? systemClock;
    this.#crypto = options.crypto ?? cryptoRegistry;
    this.#persons = options.persons ?? personNames(this.#crypto);
  }

  #now(): IsoTimestamp {
    return isoTimestamp(this.#clock);
  }

  /** Writes an entry. A customer who acts, or is acted for, is named by pseudonym, like the person in `data`. */
  async #record(scope: TenantScope, type: string, actor: ActorRef, purpose: string, data: JsonObject): Promise<unknown> {
    const by = await this.#persons.actor(scope, actor);
    return this.#ledger.append(scope, { type, actor: by, subject: `consent:${purpose}`, data, occurredAt: this.#now() });
  }

  async #person(scope: TenantScope, subjectId: string): Promise<JsonValue> {
    return asJson(await this.#persons.digest(scope, subjectId));
  }

  /** The pointer of a purpose: the version in force, and every version that was in force before it. */
  #active(scope: TenantScope, purpose: string): Promise<{ readonly value: Pointer; readonly version: number } | undefined> {
    return this.#storage.kv.get<Pointer>(scope, CONSENT_ACTIVE, purpose);
  }

  async #given(scope: TenantScope, purpose: string, subjectId: string): Promise<Stored<ConsentRecord> | undefined> {
    const stored = await this.#storage.documents.get(scope, CONSENT_RECORDS, recordKey(checkName(purpose, 'purpose'), checkText(subjectId, 'subjectId')));
    return stored as unknown as Stored<ConsentRecord> | undefined;
  }

  /** The records that `where` and `match` select, read page by page. */
  async #find(scope: TenantScope, where: Record<string, string | boolean>, match: (given: ConsentRecord) => boolean): Promise<Stored<ConsentRecord>[]> {
    const found: Stored<ConsentRecord>[] = [];
    let cursor: string | undefined;
    do {
      const page = await this.#storage.documents.query(scope, CONSENT_RECORDS, { where, limit: 200, ...(cursor === undefined ? {} : { cursor }) });
      found.push(...(page.items as unknown as Stored<ConsentRecord>[]).filter((item) => match(item.value)));
      cursor = page.cursor;
    } while (cursor !== undefined);
    return found;
  }

  async #remove(scope: TenantScope, found: readonly Stored<ConsentRecord>[]): Promise<number> {
    let removed = 0;
    for (const { id } of found) if (await this.#storage.documents.delete(scope, CONSENT_RECORDS, id)) removed += 1;
    return removed;
  }

  async getVersion(scope: TenantScope, purpose: string, version: string): Promise<ConsentVersion | undefined> {
    const key = versionKey(checkName(purpose, 'purpose'), checkName(version, 'version'));
    return (await this.#storage.documents.get(scope, CONSENT_VERSIONS, key))?.value as ConsentVersion | undefined;
  }

  async check(scope: TenantScope, query: ConsentQuery): Promise<ConsentStatus> {
    const given = (await this.#given(scope, query.purpose, query.subjectId))?.value;
    if (!given) return { granted: false, reason: 'never_given' };
    if (given.withdrawn) return { granted: false, reason: 'withdrawn' };
    const active = await this.#active(scope, query.purpose);
    if (active?.value.version !== given.version) return { granted: false, reason: 'outdated_version' };
    return { granted: true, version: given.version, grantedAt: given.grantedAt };
  }

  async recordsOf(scope: TenantScope, subjectId: string): Promise<readonly ConsentRecord[]> {
    return (await this.#find(scope, { subjectId: checkText(subjectId, 'subjectId') }, () => true)).map((item) => item.value);
  }

  async draftVersion(scope: TenantScope, input: { readonly purpose: string; readonly version: string; readonly texts: LocalizedText; readonly actor: ActorRef }): Promise<ConsentVersion> {
    const purpose = checkName(input.purpose, 'purpose');
    const version = checkName(input.version, 'version');
    const texts = checkTexts(input.texts);
    const textHash = this.#crypto.hash('sha-256', canonicalJson(texts));
    const draft: ConsentVersion = { purpose, version, texts, textHash, status: 'draft', createdBy: checkActor(input.actor), createdAt: this.#now() };
    // A version, once written, never changes its text: people agreed to exactly that.
    await this.#storage.documents.put(scope, CONSENT_VERSIONS, versionKey(purpose, version), asJson(draft), { ifVersion: 0 });
    return draft;
  }

  async versions(scope: TenantScope, options: { readonly limit?: number; readonly cursor?: string } = {}): Promise<Page<ConsentVersion>> {
    const page = await this.#storage.documents.query(scope, CONSENT_VERSIONS, options);
    return { items: page.items.map(({ value }) => value as unknown as ConsentVersion), ...(page.cursor === undefined ? {} : { cursor: page.cursor }) };
  }

  async activateVersion(scope: TenantScope, input: { readonly purpose: string; readonly version: string; readonly actor: ActorRef; readonly replaces?: string | null }): Promise<ConsentVersion> {
    const { documents, kv } = this.#storage;
    const actor = checkActor(input.actor);
    const key = versionKey(checkName(input.purpose, 'purpose'), checkName(input.version, 'version'));
    const stored = await documents.get(scope, CONSENT_VERSIONS, key);
    if (!stored) throw new PlatformError(ErrorCodes.NOT_FOUND, 'no such consent version');
    const draft = stored.value as unknown as ConsentVersion;
    const pointer = await this.#active(scope, draft.purpose);
    const inForce = pointer?.value.version === draft.version;
    if (input.replaces !== undefined && !inForce && (pointer?.value.version ?? null) !== input.replaces) throw new PlatformError(ErrorCodes.CONFLICT, 'another version of this consent came into force meanwhile');
    const earlier = [...(pointer?.value.earlier ?? [])];
    if (!inForce && (draft.status === 'active' || earlier.includes(draft.version))) {
      // It was in force and another version is now, whatever its document says: an activation stopped before the documents followed.
      if (pointer) await this.#retireOthers(scope, draft.purpose, versionKey(draft.purpose, pointer.value.version), earlier);
      throw new PlatformError(ErrorCodes.CONFLICT, 'a retired consent version cannot be put in force again');
    }
    if (draft.status === 'retired') throw new PlatformError(ErrorCodes.CONFLICT, 'a retired consent version cannot be put in force again');
    if (!inForce) {
      const previous = pointer?.value.version ?? null;
      await this.#record(scope, 'consent.version.activated', actor, draft.purpose, { version: draft.version, textHash: asJson(draft.textHash), previous });
      // The pointer decides which version is in force, and of two activations at once it lets one through.
      // It also keeps which versions were in force before: that, not the state of a document, decides what is retired.
      if (pointer) earlier.push(pointer.value.version);
      await kv.set(scope, CONSENT_ACTIVE, draft.purpose, { version: draft.version, earlier }, { ifVersion: pointer?.version ?? 0 });
    }
    // The documents follow the pointer. Repeating the activation completes whatever an earlier attempt left undone.
    const active: ConsentVersion = draft.status === 'active' ? draft : { ...draft, status: 'active', activatedAt: this.#now() };
    if (draft.status !== 'active') await documents.put(scope, CONSENT_VERSIONS, key, asJson(active), { ifVersion: stored.version });
    await this.#retireOthers(scope, draft.purpose, key, earlier);
    return active;
  }

  /**
   * Retires every version of the purpose that was in force before, and any that is still marked as
   * in force, except `keep`. A version that was in force while its document still said draft,
   * because its activation stopped half way, is retired like the others.
   */
  async #retireOthers(scope: TenantScope, purpose: string, keep: string, earlier: readonly string[]): Promise<void> {
    const { documents } = this.#storage;
    const marked = await documents.query(scope, CONSENT_VERSIONS, { where: { purpose, status: 'active' }, limit: 100 });
    const ids = new Set([...marked.items.map((item) => item.id), ...earlier.map((version) => versionKey(purpose, version))]);
    ids.delete(keep);
    for (const id of ids) {
      const other = await documents.get(scope, CONSENT_VERSIONS, id);
      if (other && other.value['status'] !== 'retired') await documents.put(scope, CONSENT_VERSIONS, id, { ...other.value, status: 'retired', retiredAt: this.#now() });
    }
  }

  async activeVersion(scope: TenantScope, purpose: string): Promise<ConsentVersion | undefined> {
    const pointer = await this.#active(scope, checkName(purpose, 'purpose'));
    return pointer && this.getVersion(scope, purpose, pointer.value.version);
  }

  async grant(scope: TenantScope, grant: ConsentGrant): Promise<ConsentRecord> {
    const purpose = checkName(grant.purpose, 'purpose');
    const subjectId = checkText(grant.subjectId, 'subjectId');
    const stamp = await this.#erasures.stamp(scope, subjectId);
    const active = await this.#active(scope, purpose);
    if (active?.value.version !== grant.version) throw new PlatformError(ErrorCodes.CONFLICT, 'consent can only be given to the version in force');
    const version = await this.getVersion(scope, purpose, grant.version);
    if (!version || !Object.hasOwn(version.texts, grant.locale)) throw invalid('the consent text does not exist in this locale');
    const channel = checkText(grant.channel, 'channel', 64);
    const given: ConsentRecord = { subjectId, purpose, version: grant.version, locale: grant.locale, channel, grantedAt: this.#now(), withdrawn: false };
    const data = { person: await this.#person(scope, subjectId), version: given.version, textHash: asJson(version.textHash), locale: given.locale, channel };
    await this.#record(scope, 'consent.granted', grant.actor ? checkActor(grant.actor) : SELF, purpose, data);
    const kept = await this.#storage.documents.put(scope, CONSENT_RECORDS, recordKey(purpose, subjectId), asJson(given));
    // An erasure that began meanwhile may have looked before this was written: then it does not stay.
    await this.#erasures.holds(scope, subjectId, stamp).catch(async (error: unknown) => {
      await this.#storage.documents.delete(scope, CONSENT_RECORDS, kept.id, { ifVersion: kept.version }).catch(() => false);
      throw error;
    });
    return given;
  }

  async withdraw(scope: TenantScope, input: ConsentQuery & { readonly actor?: ActorRef }): Promise<boolean> {
    const stored = await this.#given(scope, input.purpose, input.subjectId);
    if (!stored || stored.value.withdrawn) return false;
    const data = { person: await this.#person(scope, input.subjectId), version: stored.value.version };
    await this.#record(scope, 'consent.withdrawn', input.actor ? checkActor(input.actor) : SELF, input.purpose, data);
    const withdrawn: ConsentRecord = { ...stored.value, withdrawn: true, withdrawnAt: this.#now() };
    await this.#storage.documents.put(scope, CONSENT_RECORDS, stored.id, asJson(withdrawn), { ifVersion: stored.version });
    return true;
  }

  async require(scope: TenantScope, query: ConsentQuery, actor: ActorRef): Promise<Extract<ConsentStatus, { granted: true }>> {
    const status = await this.check(scope, query);
    if (status.granted) return status;
    await this.#record(scope, 'consent.refused', checkActor(actor), query.purpose, { person: await this.#person(scope, query.subjectId), reason: status.reason });
    throw new PlatformError(ErrorCodes.CONSENT_MISSING, `consent for ${query.purpose} is not in force: ${status.reason}`, { details: { reason: status.reason } });
  }

  async eraseSubject(scope: TenantScope, subjectId: string): Promise<number> {
    return this.#remove(scope, await this.#find(scope, { subjectId: checkText(subjectId, 'subjectId') }, () => true));
  }

  async purgeWithdrawn(scope: TenantScope, before: IsoTimestamp): Promise<number> {
    const cutoff = checkTime(before, 'before');
    const old = await this.#find(scope, { withdrawn: true }, (given) => given.withdrawnAt !== undefined && Date.parse(given.withdrawnAt) < cutoff);
    return this.#remove(scope, old);
  }
}

export function createConsentRegister(options: ConsentOptions): ConsentRegister {
  return new Consents(options);
}
