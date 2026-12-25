/** A running server with demo tenants, for tests: the real process code on a memory store and a free port. */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { TestContext } from 'node:test';
import { tenantScope, type JsonObject } from '@ameen/kernel';
import { startServer, type LogFields, type PlatformServer, type ServerOptions } from '@ameen/server';
import { PACK_HOOKS } from '../../packs/hooks.js';
import { DEMO_TENANTS, createDemoSignIn, seedDemoTenant } from '../lib/demo.mjs';
import type { DemoStaff } from '../lib/demo-staff.mjs';
import { send, type Answer, type Call } from '../lib/http-client.mjs';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const DESCRIBED = JSON.parse(readFileSync(join(ROOT, 'packages/server/openapi.json'), 'utf8')) as { paths: Record<string, Record<string, { responses: object }>> };
export const SITE = 'https://www.demo-shop.example';

export interface World {
  readonly server: PlatformServer;
  readonly log: { readonly level: string; readonly event: string; readonly fields: LogFields }[];
  readonly signIn: ReturnType<typeof createDemoSignIn>;
  call(tenant: string, path: string, call?: Call): Promise<Answer>;
  token(tenant: string, customer: string): string;
  /** Opens a session and returns its id. */
  session(tenant: string, token?: string): Promise<string>;
  say(tenant: string, sessionId: string, text: string, more?: Call & { readonly key?: string }): Promise<Answer>;
  /** What became of the requests for an action, from the receipts of the tenant's ledger. */
  outcomes(tenant: string, actionId: string): Promise<string[]>;
  /** The types and data of a tenant's ledger entries, oldest first. */
  ledger(tenant: string, type?: string): Promise<{ readonly type: string; readonly data: JsonObject }[]>;
}

export const key = (): string => `test-${Math.random().toString(36).slice(2)}-${Date.now()}`;

export async function worldOf(t: TestContext, options: { readonly tenants?: readonly (keyof typeof DEMO_TENANTS)[]; readonly config?: Record<string, unknown>; readonly server?: Partial<ServerOptions>; readonly staff?: DemoStaff } = {}): Promise<World> {
  const log: { level: string; event: string; fields: LogFields }[] = [];
  const { server: serverConfig = {}, ...config } = options.config ?? {};
  const server = await startServer({
    config: { environment: 'test', packs: { directory: join(ROOT, 'packs') }, ...config, server: { port: 0, shutdownGraceMs: 5000, widgetDirectory: join(ROOT, 'apps', 'widget', 'dist'), ...(serverConfig as object) } },
    hooks: PACK_HOOKS, log: (level, event, fields = {}) => void log.push({ level, event, fields }), ...options.server,
  });
  t.after(() => server.stop());
  const signIn = createDemoSignIn();
  for (const tenant of options.tenants ?? ['demo-shop']) await seedDemoTenant(server.modules, { tenant, pack: DEMO_TENANTS[tenant], signIn, origins: [SITE], ...(options.staff ? { staff: options.staff } : {}) });
  const call = async (tenant: string, path: string, one: Call = {}): Promise<Answer> => {
    const answer = await send(server.address, `${tenant}.localhost`, path, one);
    // Whatever a test asks for, the description of the API must have named what came.
    const described = DESCRIBED.paths[path.split('?', 1)[0] ?? '']?.[(one.method ?? (one.body === undefined ? 'GET' : 'POST')).toLowerCase()]?.responses;
    if (described && !Object.hasOwn(described, String(answer.status))) throw new Error(`openapi.json does not describe ${answer.status} for ${path}`);
    return answer;
  };
  return {
    server, log, signIn, call,
    token: (tenant, customer) => signIn.token(tenant, customer),
    async session(tenant, token) {
      const answer = await call(tenant, '/v1/disclosure', { body: {}, ...(token === undefined ? {} : { token }) });
      if (answer.status !== 200) throw new Error(`no session: ${answer.status} ${answer.text}`);
      return String(answer.json.sessionId);
    },
    say: (tenant, sessionId, text, { key: own = key(), ...more } = {}) => call(tenant, '/v1/chat', { body: { sessionId, idempotencyKey: own, input: { kind: 'text', text } }, ...more }),
    async outcomes(tenant, actionId) {
      const page = await server.modules.trust.ledger.read(tenantScope(tenant), { limit: 1000 });
      return page.records.filter(({ kind, body }) => kind === 'receipt' && body['requestedActionId'] === actionId).map(({ body }) => String(body['outcome']));
    },
    async ledger(tenant, type) {
      await server.modules.refusals.settled();
      await server.modules.identity.settled();
      const page = await server.modules.trust.ledger.read(tenantScope(tenant), { limit: 1000 });
      return page.records.map(({ body }) => ({ type: String(body['type'] ?? ''), data: (body['data'] ?? {}) as JsonObject })).filter((entry) => type === undefined || entry.type === type);
    },
  };
}
