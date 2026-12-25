/**
 * What somebody prepares while connecting a system: which pack, how the assistant presents itself,
 * where the system is, what was found there, and what each operation becomes. A draft is work in
 * progress of one tenant: it is stored, versioned and shown to that tenant's staff, and nothing
 * reads it for a customer. Decision 0069.
 */
import type { ImportedOperation, SkippedOperation } from '@ameen/action-gateway';
import type { ActionAccess, JsonObject, JsonValue, RiskTier } from '@ameen/kernel';
import { invalid } from '../input.js';

/** `ask`: the customer is asked. `customer`: the verified customer, set by the gateway. `fixed`: always this value. */
export interface InputChoice {
  readonly use: 'ask' | 'customer' | 'fixed' | 'leave_out';
  /** What the action calls it. */
  readonly name: string;
  readonly prompts: Texts;
  readonly value?: string | number | boolean;
}

export interface ResultChoice {
  readonly use: 'show' | 'mask' | 'leave_out';
  readonly personal: boolean;
  readonly name: string;
}

export interface Choice {
  readonly use: boolean;
  /** Set by a person who looked at it. An operation that changed since is not reviewed any more. */
  readonly reviewed: boolean;
  /** The action's name after `custom.`. */
  readonly action: string;
  readonly titles: Texts;
  readonly access: ActionAccess;
  readonly risk: RiskTier;
  /** The answer is for anybody, whoever asks: nobody has to sign in. For reads that hold nothing about a person. */
  readonly open: boolean;
  readonly agent: string;
  readonly subAgent: string;
  /** What customers say when they want this, in plain words. */
  readonly phrases: readonly string[];
  readonly inputs: Readonly<Record<string, InputChoice>>;
  readonly results: Readonly<Record<string, ResultChoice>>;
}
export type Texts = Readonly<Record<string, string>>;

export interface Connection {
  readonly id: string;
  readonly kind: 'rest' | 'mcp';
  readonly displayName: string;
  readonly region: string;
  readonly location: string;
  /** Where the credential is kept. Never the credential. */
  readonly credentialRef?: string;
  readonly auth?: { readonly scheme: 'bearer' | 'header'; readonly header?: string };
}

/** What a person decides. The rest of a draft is what the server found and who worked on it. */
export interface DraftContent {
  readonly title: string;
  readonly pack: string;
  readonly brand: { readonly name: string; readonly color?: string } | null;
  /** What the tenant adds to the pack's notice at the start of a conversation, by language. */
  readonly notices: Texts;
  readonly connection: Connection | null;
  readonly choices: Readonly<Record<string, Choice>>;
}

export interface Source {
  readonly kind: 'openapi' | 'tools';
  readonly title: string;
  readonly at: string;
  readonly servers: readonly string[];
  readonly operations: readonly ImportedOperation[];
  readonly skipped: readonly SkippedOperation[];
}

export interface Draft extends DraftContent {
  readonly id: string;
  readonly source: Source | null;
  readonly createdBy: string;
  readonly createdAt: string;
  readonly updatedBy: string;
  readonly updatedAt: string;
}

const MAX_CHOICES = 300;
const MAX_ENTRIES = 260;
export const MAX_PHRASES = 10;
const RISKS: readonly RiskTier[] = ['low', 'medium', 'high', 'critical'];

type Read<T> = (value: unknown, at: string) => T;
const wrong = (at: string, what: string): Error => invalid(`the draft is not usable: ${at} ${what}`);
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

const text = (max: number, least = 0): Read<string> => (value, at) => {
  if (typeof value !== 'string' || value.length > max || value.trim().length < least) throw wrong(at, `is not a text of ${least} to ${max} characters`);
  return value.trim();
};
const flag: Read<boolean> = (value, at) => {
  if (typeof value !== 'boolean') throw wrong(at, 'is not true or false');
  return value;
};
const among = <T extends string>(...known: readonly T[]): Read<T> => (value, at) => {
  if (!known.includes(value as T)) throw wrong(at, `is none of ${known.join(', ')}`);
  return value as T;
};
const scalar: Read<string | number | boolean> = (value, at) => {
  if ((typeof value === 'string' && value.length <= 500) || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) return value;
  throw wrong(at, 'is not a single value');
};
const entries = <T>(read: Read<T>, most: number, key: RegExp): Read<Readonly<Record<string, T>>> => (value, at) => {
  if (!isRecord(value) || Object.keys(value).length > most || Object.keys(value).some((name) => name.length > 700 || !key.test(name))) throw wrong(at, 'is not usable');
  return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, read(item, `${at} ${name.slice(0, 80)}`)]));
};
const listOf = <T>(read: Read<T>, most: number): Read<readonly T[]> => (value, at) => {
  if (!Array.isArray(value) || value.length > most) throw wrong(at, `is not a list of up to ${most}`);
  return value.map((item) => read(item, at));
};

/** An object with exactly these members; those named in `free` may be missing. */
function shape<T>(members: { readonly [K in keyof T]-?: Read<Exclude<T[K], undefined>> }, free: readonly (keyof T)[] = []): Read<T> {
  return (value, at) => {
    if (!isRecord(value)) throw wrong(at, 'is not an object');
    const names = Object.keys(members) as (keyof T & string)[];
    if (Object.keys(value).some((name) => !Object.hasOwn(members, name))) throw wrong(at, 'has a member it may not have');
    return Object.fromEntries(names.flatMap((name) => {
      if (value[name] === undefined && free.includes(name)) return [];
      return [[name, (members[name] as Read<unknown>)(value[name], `${at} ${name}`)]];
    })) as T;
  };
}
const orNothing = <T>(read: Read<T>): Read<T | null> => (value, at) => (value === null ? null : read(value, at));

const LOCALE = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8}){0,3}$/;
const POINTER = /^(\/[^/]{0,200}){1,14}$/;
const texts = (max: number): Read<Texts> => (value, at) => Object.fromEntries(Object.entries(entries(text(max), 32, LOCALE)(value, at)).filter(([, one]) => one !== ''));

const inputChoice = shape<InputChoice>({ use: among('ask', 'customer', 'fixed', 'leave_out'), name: text(64), prompts: texts(300), value: scalar }, ['value']);
const resultChoice = shape<ResultChoice>({ use: among('show', 'mask', 'leave_out'), personal: flag, name: text(64) });
const choice = shape<Choice>({
  use: flag, reviewed: flag, action: text(64), titles: texts(120), access: among('read', 'write'), risk: among(...RISKS), open: flag, agent: text(64), subAgent: text(64),
  phrases: listOf(text(80), MAX_PHRASES), inputs: entries(inputChoice, MAX_ENTRIES, POINTER), results: entries(resultChoice, MAX_ENTRIES, POINTER),
});
const connection = shape<Connection>({
  id: text(64, 1), kind: among('rest', 'mcp'), displayName: text(128, 1), region: text(64, 1), location: text(512, 1), credentialRef: text(256, 1),
  auth: shape<NonNullable<Connection['auth']>>({ scheme: among('bearer', 'header'), header: text(64, 1) }, ['header']),
}, ['credentialRef', 'auth']);
const brand = shape<NonNullable<DraftContent['brand']>>({ name: text(60, 1), color: text(7, 7) }, ['color']);
const content = shape<DraftContent>({
  title: text(120, 1), pack: text(64, 1), brand: orNothing(brand), notices: texts(1000), connection: orNothing(connection), choices: entries(choice, MAX_CHOICES, /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/),
});

/** What a person sent, read strictly: nothing in it that has no meaning. Whether it can be put in force is asked separately. */
export const readContent = (value: JsonObject): DraftContent => content(value, 'it');

export const contentOf = ({ title, pack, brand: own, notices, connection: where, choices }: Draft): DraftContent => ({ title, pack, brand: own, notices, connection: where, choices });
export const plain = (value: unknown): JsonValue => JSON.parse(JSON.stringify(value)) as JsonValue;
