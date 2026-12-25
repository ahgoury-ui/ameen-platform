/**
 * API keys. A key is `amk1.<tenant>.<key id>.<secret>`: the tenant and the key id say where to
 * look, and the secret, 32 random bytes, is what is checked. Only a hash of the secret is stored.
 * Every presented key costs the same work whether the tenant exists, the key exists, the key is
 * revoked or the secret is wrong: the same reads, one hash, one constant-time comparison.
 */
import {
  ErrorCodes,
  PlatformError,
  SecretValue,
  canonicalJson,
  isTenantId,
  tenantIdOf,
  type ActorRef,
  type Digest,
  type JsonObject,
  type MacKey,
  type MacTag,
  type Principal,
  type TenantId,
  type TenantScope,
} from '@ameen/kernel';
import { SYSTEM, checkedText, invalid, iso, recordedChange, unauthenticated, type IdentityDeps } from './common.js';
import { actorOf, checkRoleNames, checkScopes, guardGrant, personOf, type RoleAssignment, type Roles } from './roles.js';

export const API_KEYS = 'identity.api-keys';
export const API_KEY_USE = 'identity.api-key-use';
export const KEY_PREFIX = 'amk1';
const SECRET_BYTES = 32;
const ID_BYTES = 12;
const ID_PATTERN = /^[A-Za-z0-9_-]{16}$/;
const SECRET_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const MAX_KEY_CHARS = 160;
const HASH_CONTEXT = 'ameen.api-key.v1';
/** Compared against when there is no stored hash, so that the comparison always happens. */
const NO_HASH = new Uint8Array(32);
const DAY = 86_400_000;

export interface ApiKeyRecord {
  readonly id: string;
  readonly name: string;
  /** A digest of the secret, or a MAC of it when the platform holds a pepper key. Names its algorithm. */
  readonly hash: Digest | MacTag;
  readonly status: 'active' | 'revoked';
  readonly roles: readonly string[];
  readonly scopes: readonly string[];
  readonly createdAt: string;
  readonly createdBy: ActorRef;
  readonly expiresAt?: string;
  /** The days the key was issued for. A key that replaces it is issued for as long. */
  readonly lifetimeDays?: number;
  /** The person behind the key: whoever issued it, or the person behind the credential that did. A principal signed in with the key carries this person. */
  readonly responsible?: { readonly kind: ActorRef['kind']; readonly id: string };
  readonly revokedAt?: string;
  readonly revokedBy?: ActorRef;
  /** The key this one was issued to replace. */
  readonly replaces?: string;
}

/** What may be shown of a key: everything but the hash. */
export type ApiKeyInfo = Omit<ApiKeyRecord, 'hash'> & { readonly lastUsedAt?: string };

export interface IssuedApiKey {
  readonly info: ApiKeyInfo;
  /** The key itself. Shown now and never again: it is not stored and cannot be recovered. */
  readonly key: SecretValue;
}

export interface IssueInput {
  readonly name: string;
  readonly roles?: readonly string[];
  readonly scopes?: readonly string[];
  /** Days until the key stops working. Default: it does not expire. */
  readonly expiresInDays?: number;
  /** Who issues it. Needs `keys.manage`, and holds at this moment everything the key is to hold. */
  readonly by: Principal;
}

export interface RotateInput {
  readonly by: Principal;
  /** Hours the old key keeps working beside the new one. Default 0, at most 720. */
  readonly overlapHours?: number;
  /** Default: as long as the old key was issued for. */
  readonly expiresInDays?: number;
}

export interface ApiKeyOptions {
  /** Server-side keys for the hash, newest first. With them a copy of the database alone cannot check a guess. */
  readonly peppers?: readonly MacKey[];
  /** `lastUsedAt` is written at most this often per key. Default 5 minutes. */
  readonly lastUsedEveryMs?: number;
}

export interface ParsedKey {
  readonly tenantId: TenantId;
  readonly id: string;
  readonly secret: string;
}

/** The parts of a key text, or `undefined` for anything that is not exactly a key. */
export function parseApiKey(text: string): ParsedKey | undefined {
  if (typeof text !== 'string' || text.length > MAX_KEY_CHARS) return undefined;
  const parts = text.split('.');
  const [prefix, tenantId, id, secret] = parts;
  if (parts.length !== 4 || prefix !== KEY_PREFIX || !isTenantId(tenantId) || !ID_PATTERN.test(id ?? '') || !SECRET_PATTERN.test(secret ?? '')) return undefined;
  return { tenantId, id: id as string, secret: secret as string };
}

interface Context {
  readonly deps: IdentityDeps;
  readonly roles: Pick<Roles, 'authorize'>;
  readonly peppers: readonly MacKey[];
  readonly lastUsedEveryMs: number;
}

/** What is hashed: the secret, bound to its tenant and key id, so a stored hash is worth nothing anywhere else. */
const hashInput = (tenantId: string, id: string, secret: string): string => canonicalJson([HASH_CONTEXT, tenantId, id, secret]);

function hashOf({ deps, peppers }: Context, tenantId: string, id: string, secret: string): Digest | MacTag {
  const [pepper] = peppers;
  return pepper ? deps.crypto.mac(pepper, hashInput(tenantId, id, secret)) : deps.crypto.hash('sha-256', hashInput(tenantId, id, secret));
}

const bytesOf = (value: string): Uint8Array => new Uint8Array(Buffer.from(value, 'base64url'));

/**
 * Whether the presented secret is the one behind the stored hash. One hash and one constant-time
 * comparison are done whatever is stored, also when nothing is: `stored` absent compares with zeros.
 */
function secretMatches({ deps, peppers }: Context, stored: Digest | MacTag | undefined, tenantId: string, id: string, secret: string): boolean {
  const input = hashInput(tenantId, id, secret);
  const pepper = stored && 'kid' in stored ? peppers.find((key) => key.kid === stored.kid && key.alg === stored.alg) : undefined;
  const usable = stored !== undefined && ('kid' in stored ? pepper !== undefined : stored.alg === 'sha-256');
  const computed = pepper ? deps.crypto.mac(pepper, input).value : deps.crypto.hash('sha-256', input).value;
  const equal = deps.crypto.constantTimeEqual(bytesOf(computed), usable ? bytesOf(stored.value) : NO_HASH);
  return equal && usable;
}

export interface KeyCheck {
  readonly ok: boolean;
  /** Why not, for the audit record. */
  readonly reason?: 'key_malformed' | 'key_unknown' | 'key_revoked' | 'key_expired' | 'secret_wrong';
  readonly record?: ApiKeyRecord;
  readonly parsed?: ParsedKey;
}

/** Checks a presented key against what the tenant it names has stored. Never throws for a bad key. */
async function check(context: Context, presented: SecretValue, scopeOf: (tenantId: TenantId) => TenantScope): Promise<KeyCheck> {
  const parsed = parseApiKey(presented.reveal());
  if (!parsed) {
    secretMatches(context, undefined, '', '', '');
    return { ok: false, reason: 'key_malformed' };
  }
  const stored = (await context.deps.storage.kv.get<JsonObject>(scopeOf(parsed.tenantId), API_KEYS, parsed.id))?.value as unknown as ApiKeyRecord | undefined;
  const matches = secretMatches(context, stored?.hash, parsed.tenantId, parsed.id, parsed.secret);
  if (!stored) return { ok: false, reason: 'key_unknown', parsed };
  if (!matches) return { ok: false, reason: 'secret_wrong', parsed };
  if (stored.status !== 'active') return { ok: false, reason: 'key_revoked', parsed, record: stored };
  if (stored.expiresAt !== undefined && context.deps.clock.now() >= Date.parse(stored.expiresAt)) return { ok: false, reason: 'key_expired', parsed, record: stored };
  return { ok: true, parsed, record: stored };
}

const infoOf = ({ hash: _hash, ...info }: ApiKeyRecord, lastUsedAt?: string): ApiKeyInfo => (lastUsedAt === undefined ? info : { ...info, lastUsedAt });

const KEY_SUBJECT = 'api-key:';
const isKeyPrincipal = (principal: Principal): boolean => principal.kind === 'service' && principal.id.startsWith(KEY_SUBJECT);

/**
 * A key made with a key that was revoked while it was being made must not outlast the revocation:
 * the request was authenticated before, and the revocation looked for issued keys before this one
 * was there. So the issuing key is looked at again after the write, and the new key taken back.
 */
async function endedMeanwhile(context: Context, scope: TenantScope, id: string, by: Principal): Promise<void> {
  if (!isKeyPrincipal(by)) return;
  const issuer = (await context.deps.storage.kv.get<JsonObject>(scope, API_KEYS, by.id.slice(KEY_SUBJECT.length)))?.value as unknown as ApiKeyRecord | undefined;
  if (issuer?.status === 'active' && (issuer.expiresAt === undefined || context.deps.clock.now() < Date.parse(issuer.expiresAt))) return;
  const found = await stored(context, scope, id);
  const revoked: ApiKeyRecord = { ...found.record, status: 'revoked', revokedAt: iso(context.deps.clock.now()), revokedBy: SYSTEM };
  await recordedChange(context.deps, scope, 'identity.api_key.revoked', SYSTEM, `api-key:${id}`, { id, reason: 'issuing_key_ended' }, () => context.deps.storage.kv.set(scope, API_KEYS, id, revoked as unknown as JsonObject, { ifVersion: found.version }));
  throw new PlatformError(ErrorCodes.CONFLICT, 'the key this one was issued with is no longer active');
}

async function issue(context: Context, scope: TenantScope, input: IssueInput, replaces?: string): Promise<IssuedApiKey> {
  const { deps } = context;
  const tenantId = tenantIdOf(scope);
  await context.roles.authorize(scope, input.by, 'keys.manage');
  const days = input.expiresInDays;
  if (days !== undefined && (!Number.isSafeInteger(days) || days < 1 || days > 3660)) throw invalid('expiresInDays must be a whole number from 1 to 3660');
  const [roles, scopes] = [checkRoleNames(input.roles ?? [], 'tenant'), checkScopes(input.scopes ?? [])];
  // A key is never worth more than whoever makes it: otherwise issuing keys would be a way to any role.
  await guardGrant(deps, scope, input.by, roles, scopes, 'api-key');
  const id = Buffer.from(deps.crypto.randomBytes(ID_BYTES)).toString('base64url');
  const secret = Buffer.from(deps.crypto.randomBytes(SECRET_BYTES)).toString('base64url');
  const now = deps.clock.now();
  const responsible = personOf(input.by);
  // A key issued with a key does not outlive it: when the issuing key ends, so does what it made.
  const issuerEnds = isKeyPrincipal(input.by) && input.by.expiresAt !== undefined ? Date.parse(input.by.expiresAt) : Infinity;
  const ends = Math.min(days === undefined ? Infinity : now + days * DAY, issuerEnds);
  const stored: ApiKeyRecord = {
    id,
    name: checkedText(input.name, 'name', 128),
    hash: hashOf(context, tenantId, id, secret),
    status: 'active',
    roles,
    scopes,
    createdAt: iso(now),
    createdBy: actorOf(input.by),
    ...(Number.isFinite(ends) ? { expiresAt: iso(ends) } : {}),
    ...(days === undefined ? {} : { lifetimeDays: days }),
    ...(responsible === undefined ? {} : { responsible }),
    ...(replaces === undefined ? {} : { replaces }),
  };
  // Recorded first: a key that works is always a key the ledger knows.
  const facts = { id, name: stored.name, roles: [...roles], scopes: [...scopes], expiresAt: stored.expiresAt ?? null, responsible: responsible ?? null, replaces: replaces ?? null };
  await recordedChange(deps, scope, 'identity.api_key.issued', stored.createdBy, `api-key:${id}`, facts, () => deps.storage.kv.set(scope, API_KEYS, id, stored as unknown as JsonObject, { ifVersion: 0 }));
  await endedMeanwhile(context, scope, id, input.by);
  return { info: infoOf(stored), key: new SecretValue(`${KEY_PREFIX}.${tenantId}.${id}.${secret}`) };
}

async function stored(context: Context, scope: TenantScope, id: string): Promise<{ record: ApiKeyRecord; version: number }> {
  const found = ID_PATTERN.test(id) ? await context.deps.storage.kv.get<JsonObject>(scope, API_KEYS, id) : undefined;
  if (!found) throw new PlatformError(ErrorCodes.NOT_FOUND, 'no such API key');
  return { record: found.value as unknown as ApiKeyRecord, version: found.version };
}

/** More steps than anyone needs. A key at the end of a longer chain is refused, not half checked. */
const MAX_CHAIN = 16;

/** Everyone a key answers for: the person behind it, whoever issued it, and the same for the key it was issued with, back to the first. */
async function behind(context: Context, scope: TenantScope, record: ApiKeyRecord): Promise<readonly { readonly kind: ActorRef['kind']; readonly id: string }[]> {
  const people = new Map<string, { readonly kind: ActorRef['kind']; readonly id: string }>();
  for (let [key, steps]: [ApiKeyRecord, number] = [record, 0]; ; steps += 1) {
    for (const who of [key.responsible, key.createdBy]) {
      if (who !== undefined && (who.kind === 'staff' || who.kind === 'service') && !who.id.startsWith(KEY_SUBJECT)) people.set(`${who.kind}:${who.id}`, { kind: who.kind, id: who.id });
    }
    if (!key.createdBy.id.startsWith(KEY_SUBJECT)) return [...people.values()];
    const issuer = (await context.deps.storage.kv.get<JsonObject>(scope, API_KEYS, key.createdBy.id.slice(KEY_SUBJECT.length)))?.value as unknown as ApiKeyRecord | undefined;
    if (issuer === undefined || steps === MAX_CHAIN) throw unauthenticated('issuing_key_unknown', 'the API key was not accepted');
    key = issuer;
  }
}

async function revoke(context: Context, scope: TenantScope, id: string, by: Principal): Promise<ApiKeyInfo> {
  const { deps } = context;
  await context.roles.authorize(scope, by, 'keys.manage');
  const found = await stored(context, scope, id);
  if (found.record.status === 'revoked') return infoOf(found.record);
  const actor = actorOf(by);
  const revoked: ApiKeyRecord = { ...found.record, status: 'revoked', revokedAt: iso(deps.clock.now()), revokedBy: actor };
  await recordedChange(deps, scope, 'identity.api_key.revoked', actor, `api-key:${id}`, { id }, () => deps.storage.kv.set(scope, API_KEYS, id, revoked as unknown as JsonObject, { ifVersion: found.version }));
  return infoOf(revoked);
}

/**
 * Revokes a key and every working key that was issued with it, and with those, and so on: a key
 * that is taken away because it leaked takes with it what whoever held it could have made.
 */
async function revokeWithIssued(context: Context, scope: TenantScope, id: string, by: Principal): Promise<ApiKeyInfo> {
  const info = await revoke(context, scope, id, by);
  const seen = new Set([id]);
  for (let round = [id]; round.length > 0;) {
    const next: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await context.deps.storage.kv.list(scope, API_KEYS, { limit: 100, ...(cursor === undefined ? {} : { cursor }) });
      for (const entry of page.items) {
        const record = entry.value as unknown as ApiKeyRecord;
        if (seen.has(record.id) || !round.some((issuer) => record.createdBy?.id === `${KEY_SUBJECT}${issuer}`)) continue;
        seen.add(record.id);
        next.push(record.id);
        await revoke(context, scope, record.id, by);
      }
      cursor = page.cursor;
    } while (cursor !== undefined);
    round = next;
  }
  return info;
}

/**
 * A new key in place of a working one, with its name, roles and scopes, for as long as the old one
 * was issued for. Whoever rotates must hold what the key holds, as for a new key, and becomes the
 * person behind the new one. A key that is revoked or has expired is not rotated: it is over, and
 * a new key is issued in the ordinary way. The old key stops at once, or after `overlapHours`.
 */
async function rotate(context: Context, scope: TenantScope, id: string, input: RotateInput): Promise<IssuedApiKey> {
  const { deps } = context;
  await context.roles.authorize(scope, input.by, 'keys.manage');
  const hours = input.overlapHours ?? 0;
  if (!Number.isSafeInteger(hours) || hours < 0 || hours > 720) throw invalid('overlapHours must be a whole number from 0 to 720');
  const old = await stored(context, scope, id);
  const now = deps.clock.now();
  if (old.record.status !== 'active') throw new PlatformError(ErrorCodes.CONFLICT, 'a revoked key cannot be rotated');
  if (old.record.expiresAt !== undefined && now >= Date.parse(old.record.expiresAt)) throw new PlatformError(ErrorCodes.CONFLICT, 'an expired key cannot be rotated');
  const days = input.expiresInDays ?? old.record.lifetimeDays;
  // A key that had an end keeps one: rotation is not a way to a key that lasts for ever.
  if (old.record.expiresAt !== undefined && days === undefined) throw invalid('this key expires, so its replacement needs expiresInDays');
  const issued = await issue(context, scope, { name: old.record.name, roles: old.record.roles, scopes: old.record.scopes, by: input.by, ...(days === undefined ? {} : { expiresInDays: days }) }, id);
  if (hours === 0) await revoke(context, scope, id, input.by);
  else {
    const until = iso(Math.min(now + hours * 3_600_000, old.record.expiresAt === undefined ? Infinity : Date.parse(old.record.expiresAt)));
    const facts = { id, expiresAt: until, replacedBy: issued.info.id };
    await recordedChange(deps, scope, 'identity.api_key.expiry_set', actorOf(input.by), `api-key:${id}`, facts, () => deps.storage.kv.set(scope, API_KEYS, id, { ...old.record, expiresAt: until } as unknown as JsonObject, { ifVersion: old.version }));
  }
  return issued;
}

/** Notes that a key was used, at most once per interval. Never fails the request it belongs to. */
async function touch(context: Context, scope: TenantScope, id: string): Promise<void> {
  const { deps, lastUsedEveryMs } = context;
  try {
    const seen = await deps.storage.kv.get<string>(scope, API_KEY_USE, id);
    const now = deps.clock.now();
    if (seen && now - Date.parse(seen.value) < lastUsedEveryMs) return;
    await deps.storage.kv.set(scope, API_KEY_USE, id, iso(now));
  } catch {
    // When a key was last used is information for its owner, not a condition for using it.
  }
}

export interface ApiKeys {
  /** A new key for the scope's tenant. The key text is in the result and nowhere else. */
  issue(scope: TenantScope, input: IssueInput): Promise<IssuedApiKey>;
  /** Stops a key for good, and with it every key that was issued with it. Revoking a revoked key revokes what it issued and changes nothing else. */
  revoke(scope: TenantScope, id: string, by: Principal): Promise<ApiKeyInfo>;
  rotate(scope: TenantScope, id: string, input: RotateInput): Promise<IssuedApiKey>;
  list(scope: TenantScope, options?: { readonly limit?: number; readonly cursor?: string }): Promise<{ readonly items: readonly ApiKeyInfo[]; readonly cursor?: string }>;
  get(scope: TenantScope, id: string): Promise<ApiKeyInfo | undefined>;
}

export interface ApiKeyInternals extends ApiKeys {
  check(presented: SecretValue, scopeOf: (tenantId: TenantId) => TenantScope): Promise<KeyCheck>;
  touch(scope: TenantScope, id: string): Promise<void>;
  /** The staff and services a key answers for. `unauthenticated` when that cannot be told. */
  behind(scope: TenantScope, record: ApiKeyRecord): Promise<readonly RoleAssignment['subject'][]>;
}

export function createApiKeys(deps: IdentityDeps, roles: Pick<Roles, 'authorize'>, options: ApiKeyOptions = {}): ApiKeyInternals {
  const context: Context = { deps, roles, peppers: options.peppers ?? [], lastUsedEveryMs: options.lastUsedEveryMs ?? 300_000 };
  const lastUsed = async (scope: TenantScope, id: string): Promise<string | undefined> => (await deps.storage.kv.get<string>(scope, API_KEY_USE, id))?.value;
  return {
    issue: (scope, input) => issue(context, scope, input),
    revoke: (scope, id, by) => revokeWithIssued(context, scope, id, by),
    rotate: (scope, id, input) => rotate(context, scope, id, input),
    async list(scope, { limit = 50, cursor } = {}) {
      const page = await deps.storage.kv.list(scope, API_KEYS, { limit, ...(cursor === undefined ? {} : { cursor }) });
      const items = await Promise.all(page.items.map(async (entry) => infoOf(entry.value as unknown as ApiKeyRecord, await lastUsed(scope, entry.key))));
      return { items, ...(page.cursor === undefined ? {} : { cursor: page.cursor }) };
    },
    async get(scope, id) {
      const found = ID_PATTERN.test(id) ? await deps.storage.kv.get<JsonObject>(scope, API_KEYS, id) : undefined;
      return found && infoOf(found.value as unknown as ApiKeyRecord, await lastUsed(scope, id));
    },
    check: (presented, scopeOf) => check(context, presented, scopeOf),
    touch: (scope, id) => touch(context, scope, id),
    behind: (scope, record) => behind(context, scope, record),
  };
}
