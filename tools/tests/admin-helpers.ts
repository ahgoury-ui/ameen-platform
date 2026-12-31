/** A running server with staff who can sign in, and the ways two of them make a change over the admin API. */
import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import type { JsonObject } from '@ameen/kernel';
import type { ServerOptions } from '@ameen/server';
import type { StoreAdapter } from '@ameen/store';
import { CONSOLE_HOST, createDemoStaff, type DemoStaff } from '../lib/demo-staff.mjs';
import { send, type Answer } from '../lib/http-client.mjs';
import { worldOf, type World } from './server-helpers.js';

export const PLATFORM = 'ameen-platform';

export interface Ask {
  readonly body?: JsonObject;
  readonly method?: string;
  readonly headers?: Record<string, string>;
  /** Goes away when it says so: the answer is what came until then. */
  readonly enough?: (sofar: Buffer) => boolean;
}

export interface AdminWorld extends World {
  readonly staff: DemoStaff;
  /** One request of a member of staff to the admin API. `where` is a tenant, or the platform by its reserved id. */
  ask(where: string, who: string, path: string, one?: Ask): Promise<Answer>;
  /** The same, and the answer must be 200. */
  ok(where: string, who: string, path: string, one?: Ask): Promise<any>;
  /** Replaces something, over the version it has now, as somebody does who has just looked at it. */
  put(where: string, who: string, path: string, body: JsonObject): Promise<any>;
  /** The body with the version of what it replaces, for the endpoints that ask for one. */
  overSeen(where: string, who: string, path: string, body: JsonObject): Promise<JsonObject>;
  /** Carries a request for a change through a second person and into effect. Returns the change. */
  twoPeople(where: string, maker: string, checker: string, path: string, body: JsonObject): Promise<any>;
  /** The second half alone. */
  decide(where: string, maker: string, checker: string, id: string): Promise<any>;
}

export const hostOf = (where: string): string => (where === PLATFORM ? CONSOLE_HOST : `${where}.localhost`);

/** Told of every call to the store before it is made, such as `documents.put`. It may refuse it by throwing, or answer in its place. */
export type Before = (call: string, args: readonly any[]) => { readonly instead: unknown } | void | Promise<{ readonly instead: unknown } | void>;

export function watched(before: Before): (store: StoreAdapter) => StoreAdapter {
  const around = <T extends object>(name: string, part: T): T => Object.fromEntries(Object.entries(part).map(([method, run]) => [method, typeof run !== 'function' ? run : async (...args: unknown[]) => {
    const answer = await before(`${name}.${method}`, args);
    return answer ? answer.instead : run.apply(part, args);
  }])) as T;
  const parts = <T extends object>(whole: T): T => Object.fromEntries(Object.entries(whole).map(([name, part]) => [name, typeof part === 'object' ? around(name, part as object) : part])) as T;
  return (store) => ({ storage: { ...parts(store.storage), events: { ...around('events', store.storage.events), subscribe: store.storage.events.subscribe } }, platform: parts(store.platform) });
}

export async function adminWorld(t: TestContext, options: Omit<Parameters<typeof worldOf>[1] & object, 'staff'> & { readonly settings?: Record<string, unknown>; readonly site?: string; readonly claims?: () => Record<string, unknown> } = {}): Promise<AdminWorld> {
  const { claims = () => ({}), settings = {}, site = 'http://localhost:1', server: more = {}, ...rest } = options;
  const staff = createDemoStaff(site);
  const server: Partial<ServerOptions> = { settings: { consoleHost: CONSOLE_HOST, platformIssuers: [staff.platformIssuer()], ...settings }, ...more };
  const world = await worldOf(t, { ...rest, staff, server });
  const ask: AdminWorld['ask'] = (where, who, path, { body, method, headers = {}, enough } = {}) => send(world.server.address, hostOf(where), `/admin/api${path}`, { token: staff.token(where, who, claims()), headers, ...(body === undefined ? {} : { body }), ...(method === undefined ? {} : { method }), ...(enough === undefined ? {} : { enough }) });
  const ok: AdminWorld['ok'] = async (where, who, path, one) => {
    const answer = await ask(where, who, path, one);
    assert.equal(answer.status, 200, `${who} ${one?.method ?? ''} ${path}: ${answer.status} ${answer.text}`);
    return answer.json;
  };
  const seen = async (where: string, who: string, path: string, body: any): Promise<number | undefined> => {
    if (path.startsWith('/tenant/')) return (await ok(where, who, '/tenant')).versions[path.slice('/tenant/'.length)];
    if (path === '/models') return (await ok(where, who, path)).version;
    const same: Record<string, (one: any) => boolean> = { '/roles': ({ subject }) => subject.kind === body.kind && subject.id === body.subject, '/agents': ({ id }) => id === body.id, '/exchanges': ({ audience }) => audience === body.audience };
    return same[path] && ((await ok(where, who, path)).items.find(same[path])?.version ?? 0);
  };
  const overSeen: AdminWorld['overSeen'] = async (where, who, path, body) => {
    const version = await seen(where, who, path, body);
    return version === undefined ? body : { ...body, version };
  };
  const put: AdminWorld['put'] = async (where, who, path, body) => ok(where, who, path, { method: 'PUT', body: await overSeen(where, who, path, body) });
  const changes = (where: string): string => (where === PLATFORM ? '/platform/changes' : '/changes');
  const decide: AdminWorld['decide'] = async (where, maker, checker, id) => {
    // Rules that would replace others are looked at first, as nobody can approve them unseen.
    if (where !== PLATFORM && (await ok(where, checker, `/changes/${id}`)).effect?.state === 'missing') await ok(where, checker, `/changes/${id}/effect`, { body: {} });
    await ok(where, checker, `${changes(where)}/${id}/decision`, { body: { approve: true } });
    return (await ok(where, maker, `${changes(where)}/${id}/apply`, { body: {} })).change;
  };
  return { ...world, staff, ask, ok, put, overSeen, decide, twoPeople: async (where, maker, checker, path, body) => decide(where, maker, checker, (await ok(where, maker, path, { body: { reason: 'for the test', ...body } })).change.id) };
}

/** One queue in which people answer the customers of a demo tenant. */
export const QUEUES = { queues: [{ name: 'service', title: { en: 'Customer service', ar: 'خدمة العملاء' } }], standard: 'service', waitHours: 72, answerMinutes: 15 };
