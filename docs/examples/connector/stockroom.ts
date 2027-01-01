/**
 * A connector for a program that does not exist: the stockroom of a small shop. It speaks neither
 * JSON nor REST. A request is a form, signed with a key that both sides know; an answer is lines of
 * `name=value`. That is why it needs code. The guide is docs/guides/write-a-connector.md.
 */
import type { Outbound, PreparedCall, PreparingConnectorAdapter } from '@ameen/action-gateway';
import { ErrorCodes, PlatformError, cryptoRegistry, isPlatformError, tenantIdOf, type ConnectorCall, type ConnectorDef, type ConnectorOperation, type ErrorCode, type JsonObject, type SecretsPort, type TenantScope } from '@ameen/kernel';

export interface StockroomParts {
  readonly outbound: Pick<Outbound, 'check' | 'send'>;
  readonly secrets: SecretsPort;
  readonly now: () => number;
}

const text = (name: string, classification = 'internal') => ({ name, type: 'string', classification });
/** What the program can do. `customer` and `mobile` are about a person, and say so. */
const OPERATIONS: readonly ConnectorOperation[] = [
  { name: 'find', access: 'read', inputs: [text('customer', 'personal'), text('parcel')], outputs: [text('parcel'), text('shelf'), text('mobile', 'personal')] },
  { name: 'move', access: 'write', inputs: [text('customer', 'personal'), text('parcel'), text('shelf')], outputs: [text('parcel'), text('shelf')] },
];
const MOST_BYTES = 64 * 1024;

/** `reason` is for the log and the receipt. It is a word of ours: never what the system said, and never a value. */
const fail = (code: ErrorCode, reason: string, more: JsonObject = {}): PlatformError => new PlatformError(code, `stockroom: ${reason}`, { details: { reason, ...more } });

/** What a status means. Each refusal has a code that says so, since for everything else a write counts as not known. */
function refusalOf(status: number): ErrorCode | undefined {
  if (status >= 200 && status < 300) return undefined;
  if (status === 401 || status === 403) return ErrorCodes.CREDENTIAL_MISSING;
  if (status === 404) return ErrorCodes.NOT_FOUND;
  if (status === 409) return ErrorCodes.CONFLICT;
  if (status === 429) return ErrorCodes.RATE_LIMITED;
  return status >= 400 && status < 500 ? ErrorCodes.VALIDATION_FAILED : ErrorCodes.UNAVAILABLE;
}

function linesOf(body: Uint8Array): JsonObject {
  const lines = new TextDecoder().decode(body).split('\n').filter((line) => line.trim() !== '');
  const pairs = lines.map((line) => /^([a-z]{1,32})=(.*)$/.exec(line));
  if (pairs.length === 0 || pairs.includes(null)) throw fail(ErrorCodes.UNAVAILABLE, 'answer_unreadable');
  return Object.fromEntries(pairs.map((pair) => [pair?.[1], pair?.[2]])) as JsonObject;
}

/** The form that is sent: only what the operation declares, each of it a text. */
function formOf(operation: ConnectorOperation, { params, access, idempotencyKey }: ConnectorCall): string {
  const form = new URLSearchParams({ do: operation.name });
  for (const { name } of operation.inputs) {
    const value = params[name];
    if (typeof value !== 'string' || value === '' || value.length > 200) throw fail(ErrorCodes.VALIDATION_FAILED, 'input_invalid');
    form.set(name, value);
  }
  if (Object.keys(params).some((name) => !form.has(name) || name === 'do')) throw fail(ErrorCodes.VALIDATION_FAILED, 'input_unknown');
  if (access === 'write') {
    // The stockroom does nothing twice under one number. Without a number nothing may be changed.
    if (!idempotencyKey) throw fail(ErrorCodes.VALIDATION_FAILED, 'key_missing');
    form.set('request', idempotencyKey);
  }
  return form.toString();
}

async function signerOf(secrets: SecretsPort, scope: TenantScope, { credentialRef }: ConnectorDef): Promise<(body: string) => string> {
  if (credentialRef === undefined) throw fail(ErrorCodes.CREDENTIAL_MISSING, 'credential_missing');
  const secret = await secrets.resolve(scope, credentialRef).catch(() => Promise.reject(fail(ErrorCodes.CREDENTIAL_MISSING, 'credential_unresolved')));
  return (body) => cryptoRegistry.mac(cryptoRegistry.importSecretKey({ alg: 'hmac-sha-256', kid: 'stockroom', bytes: new TextEncoder().encode(secret.reveal()) }), body).value;
}

export function createStockroomConnector({ outbound, secrets, now }: StockroomParts): PreparingConnectorAdapter {
  /** Everything that can be refused is refused here, before anything is sent. */
  async function prepare(scope: TenantScope, connector: ConnectorDef, call: ConnectorCall): Promise<PreparedCall> {
    const operation = OPERATIONS.find(({ name }) => name === call.operation);
    if (!operation) throw fail(ErrorCodes.BINDING_MISSING, 'operation_missing');
    if (operation.access === 'write' && (call.access !== 'write' || connector.readOnly)) throw fail(ErrorCodes.FORBIDDEN, 'operation_is_a_write');
    const body = formOf(operation, call);
    const pinned = await outbound.check(tenantIdOf(scope), connector.location);
    const sign = await signerOf(secrets, scope, connector);

    return {
      async send(signal) {
        const isWrite = operation.access === 'write';
        const headers = { 'content-type': 'application/x-www-form-urlencoded', 'x-signature': sign(body) };
        const reply = await outbound.send(pinned, { method: 'POST', headers, body, maxResponseBytes: MOST_BYTES, timeoutMs: call.timeoutMs, ...(signal ? { signal } : {}) }).catch((error: unknown) => {
          // The answer was too large, and it was a yes: the change was made.
          const status = isPlatformError(error) ? Number(error.details?.['status']) : 0;
          throw isWrite && status >= 200 && status < 300 ? fail(ErrorCodes.UNAVAILABLE, 'answer_too_large', { completed: true }) : error;
        });
        const refused = refusalOf(reply.status);
        if (refused) throw fail(refused, 'system_refused', { status: reply.status });
        try {
          return { data: linesOf(reply.body), truncated: false };
        } catch (error) {
          throw isWrite ? fail(ErrorCodes.UNAVAILABLE, 'answer_unreadable', { completed: true }) : error;
        }
      },
    };
  }

  return Object.freeze({
    kind: 'stockroom',
    supportsWrite: true,
    prepare,
    invoke: async (scope: TenantScope, connector: ConnectorDef, call: ConnectorCall) => (await prepare(scope, connector, call)).send(call.signal),
    discover: async () => OPERATIONS,
    async health(scope: TenantScope, connector: ConnectorDef) {
      const started = now();
      let detail: string;
      try {
        const reply = await outbound.send(await outbound.check(tenantIdOf(scope), connector.location), { method: 'GET', headers: {}, maxResponseBytes: MOST_BYTES, timeoutMs: 5000 });
        detail = `status ${String(reply.status)}`;
      } catch (error) {
        detail = isPlatformError(error) ? error.code : 'unreachable';
      }
      return { ok: /^status [234]/.test(detail), latencyMs: Math.max(0, now() - started), checkedAt: new Date(now()).toISOString(), detail };
    },
  });
}
