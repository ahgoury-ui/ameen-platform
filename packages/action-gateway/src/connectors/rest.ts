/**
 * The REST connector. Operations are declared in the connector definition; a call names one and
 * supplies parameters. Everything that can be refused without sending is refused in `prepare`:
 * an unknown operation, a write through a read, parameters that do not fit, a destination that is
 * not permitted, a credential that cannot be had. The answer is JSON, bounded in size; what the
 * system says in an error is mapped to a code and never repeated.
 */
import { ErrorCodes, isPlatformError, tenantIdOf, type ConnectorCall, type ConnectorDef, type ConnectorHealth, type ConnectorResult, type JsonValue, type SecretsPort, type TenantScope } from '@ameen/kernel';
import { completed, fail, iso, own, reasonOf } from '../common.js';
import type { Outbound, TransportReply } from '../outbound/guard.js';
import type { PreparedCall, PreparingConnectorAdapter } from './types.js';
import { credentials, statusCode } from './http.js';
import { buildRequest, readOperations, type RestOperation } from './rest-request.js';

export interface RestOptions {
  readonly outbound: Outbound;
  readonly secrets: SecretsPort | undefined;
  readonly maxResponseBytes: number;
  readonly clock: { now(): number };
}

function parseBody(reply: TransportReply): JsonValue {
  const text = Buffer.from(reply.body).toString('utf8');
  if (text.trim() === '') return null;
  try {
    // A member named `__proto__` is dropped: no later step should ever have to wonder what it would do.
    return JSON.parse(text, (key, value: unknown) => (key === '__proto__' ? undefined : value)) as JsonValue;
  } catch {
    throw fail(ErrorCodes.UNAVAILABLE, 'result_not_json');
  }
}

/**
 * A write that was answered with something the guard does not pass on. Under a status of success
 * the write was carried out, whatever came with it. A redirect says neither yes nor no: it is not
 * followed, and what became of the write is not known.
 */
function writeAnswered(error: unknown): never {
  const status = isPlatformError(error) ? error.details?.['status'] : undefined;
  if (typeof status === 'number' && status >= 200 && status < 300) throw completed(reasonOf(error), { status });
  if (typeof status === 'number' && status >= 300 && status < 400) throw fail(ErrorCodes.OUTCOME_UNKNOWN, 'redirect_on_write', { status });
  throw error;
}

function operationOf(connector: ConnectorDef, call: ConnectorCall): RestOperation {
  let operation: RestOperation | undefined;
  const refused = new Set<string>();
  try {
    operation = readOperations(connector, (name) => void refused.add(name)).get(call.operation);
  } catch {
    throw fail(ErrorCodes.BINDING_MISSING, 'connector_operations_invalid');
  }
  if (refused.has(call.operation)) throw fail(ErrorCodes.BINDING_MISSING, 'operation_header_refused');
  if (!operation) throw fail(ErrorCodes.BINDING_MISSING, 'operation_missing');
  // A read may never be the way to a write: that would go round approval and confirmation.
  if (operation.access === 'write' && call.access !== 'write') throw fail(ErrorCodes.FORBIDDEN, 'operation_is_a_write');
  if (operation.access === 'write' && connector.readOnly) throw fail(ErrorCodes.FORBIDDEN, 'connector_read_only');
  return operation;
}

async function health(options: RestOptions, scope: TenantScope, connector: ConnectorDef): Promise<ConnectorHealth> {
  const started = options.clock.now();
  let ok = false;
  let detail = 'unreachable';
  try {
    const path = own(connector.settings, 'healthPath');
    const base = new URL(connector.location);
    const pinned = await options.outbound.check(tenantIdOf(scope), `${base.origin}${typeof path === 'string' && /^\/[A-Za-z0-9._~/-]{0,255}$/.test(path) && !path.includes('..') ? path : base.pathname}`);
    const reply = await options.outbound.send(pinned, { method: 'GET', headers: { accept: 'application/json' }, maxResponseBytes: options.maxResponseBytes, timeoutMs: 5000 });
    ok = reply.status < 500;
    detail = `status ${reply.status}`;
  } catch (error) {
    detail = isPlatformError(error) ? String(error.details?.['reason'] ?? error.code) : 'unreachable';
  }
  return { ok, latencyMs: Math.max(0, options.clock.now() - started), checkedAt: iso(options.clock.now()), detail };
}

export function createRestAdapter(options: RestOptions): PreparingConnectorAdapter {
  const { outbound, secrets } = options;

  async function prepare(scope: TenantScope, connector: ConnectorDef, call: ConnectorCall): Promise<PreparedCall> {
    const tenantId = tenantIdOf(scope);
    const operation = operationOf(connector, call);
    const request = buildRequest(connector, operation, call.params, call.idempotencyKey);
    const pinned = await outbound.check(tenantId, request.url);
    const secretHeaders = await credentials(secrets, scope, connector, call);
    return {
      async send(signal) {
        const sending = outbound.send(pinned, {
          method: request.method,
          headers: { ...request.headers, ...secretHeaders() },
          ...(request.body === undefined ? {} : { body: request.body }),
          maxResponseBytes: options.maxResponseBytes,
          timeoutMs: call.timeoutMs,
          ...(signal ? { signal } : {}),
        });
        const reply = await (operation.access === 'write' ? sending.catch(writeAnswered) : sending);
        const code = statusCode(reply.status);
        if (code) throw fail(code, 'system_refused', { status: reply.status });
        try {
          return { data: parseBody(reply), truncated: false } satisfies ConnectorResult;
        } catch (error) {
          // The system took the write and said so. What else it said cannot be read, and changes nothing about that.
          throw operation.access === 'write' ? completed(reasonOf(error)) : error;
        }
      },
    };
  }

  return {
    kind: 'rest',
    supportsWrite: true,
    carriesDelegated: true,
    prepare,
    invoke: async (scope, connector, call) => (await prepare(scope, connector, call)).send(call.signal),
    async discover(_scope, connector) {
      return [...readOperations(connector).values()].map((operation) => ({ name: operation.name, access: operation.access, inputs: [], outputs: [], description: `${operation.method} ${operation.path}` }));
    },
    health: (scope, connector) => health(options, scope, connector),
  };
}
