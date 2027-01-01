/**
 * What an endpoint of the admin API is. Every endpoint is one of these and is listed in one table
 * (./routes.ts), which drives how a request is served, how the API is described and which roles
 * the tests try. The permission is a required part of the type: an endpoint without one does not compile.
 */
import type { Permission } from '@ameen/identity';
import type { JsonObject, Principal, TenantScope } from '@ameen/kernel';
import type { Input, Shape } from './input.js';

export type Method = 'GET' | 'POST' | 'PUT';

/** The parts of the admin API. A part exists only where something behind it does what its endpoints say. */
export const SECTIONS = Object.freeze([
  'session', 'tenant', 'switches', 'keys', 'identity', 'roles', 'agents', 'packs', 'actions', 'connect', 'connectors', 'knowledge', 'policies', 'models', 'usage', 'plan', 'quality',
  'approvals', 'break-glass', 'conversations', 'workflows', 'cases', 'channels', 'consent', 'data-requests', 'retention', 'audit', 'evidence', 'security-export', 'configuration', 'platform',
] as const);
export type Section = (typeof SECTIONS)[number];

export interface Call {
  /** The tenant of the host name, or the platform's reserved scope. Never from the request's content. */
  readonly scope: TenantScope;
  readonly by: Principal;
  /** Named parts of the path. */
  readonly params: Readonly<Record<string, string>>;
  readonly input: Input;
  /** Whether the caller holds a permission. For what to show, not for what to allow: that is the route's permission. */
  holds(permission: Permission): boolean;
}

/** An answer that is a file. It is made while it is sent, so nothing is known of its length, and one that ends before its time has no end the reader could take for one. */
export class Download {
  constructor(
    readonly name: string,
    readonly body: AsyncIterable<Uint8Array>,
  ) {}
}

export interface Route {
  readonly method: Method;
  /** Below the API's prefix, with `:name` for a part that is given. */
  readonly path: string;
  /** `tenant`: at a tenant's host, about that tenant. `platform`: at the platform's own host. */
  readonly level: 'tenant' | 'platform';
  readonly section: Section;
  /** Any one of these is needed. `signed-in` is for the caller's own sign-in only. */
  readonly permission: readonly [Permission, ...Permission[]] | 'signed-in';
  /** Whether it can change anything. A read by POST carries what it looks for in its body, so that no identifier of a person is in an address. */
  readonly writes: boolean;
  /** One sentence for the description of the API. */
  readonly summary: string;
  /** What the query (GET) or the body holds. Anything else in it is refused. */
  readonly input: Shape;
  /** Set when the answer can hold personal data: the reading is recorded, and what is not for the caller's role is masked. */
  readonly personal?: { readonly what: string; readonly clearWith: Permission; /** The answer says itself, as `yours`, whether the caller has what it is about. Only then it is clear, and taking it was the record. */ readonly ifYours?: true };
  /** Set when a whole bundle can be in the body. */
  readonly large?: true;
  /** Set when a trial may do it, although it is no plain reading: see ./trials/may.ts. */
  readonly trial?: true;
  /** Set when the answer is a file: its type. */
  readonly file?: string;
  run(call: Call): Promise<unknown>;
}

export type Answer = JsonObject;

/** What most routes of one section share. */
export function routes(level: Route['level'], section: Section, list: readonly Omit<Route, 'level' | 'section'>[]): readonly Route[] {
  return list.map((route) => Object.freeze({ level, section, ...route }));
}
