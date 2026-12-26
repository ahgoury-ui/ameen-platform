/**
 * The connector for tool servers (MCP over Streamable HTTP). Its tools are those the tenant
 * approved and no others. A call opens a session, asks the server for its list, compares the tool
 * with the one that was approved, and only then calls it, in the same session. All of that is done
 * before the action counts as started, so a tool that changed is a refusal and not a failure.
 */
import { ErrorCodes, isPlatformError, tenantIdOf, type ConnectorCall, type ConnectorDef, type CryptoRegistry, type JsonObject, type SecretsPort, type TenantScope } from '@ameen/kernel';
import { completed, fail, iso, isRecord, own, reasonOf } from '../common.js';
import { authOf, credentials } from '../connectors/http.js';
import type { PreparedCall, PreparingConnectorAdapter } from '../connectors/types.js';
import type { Outbound } from '../outbound/guard.js';
import { valueOfResult } from './result.js';
import { openSession, type Session } from './session.js';
import { listTools, readApprovedTools, type ApprovedTool, type ToolDefinition } from './tools.js';

export interface McpOptions {
  readonly outbound: Outbound;
  readonly secrets: SecretsPort | undefined;
  readonly crypto: CryptoRegistry;
  /** One answer of a server, with all it says beside the result. A list of tools can be larger than any result; what an action may return is bounded by the gateway. */
  readonly maxResponseBytes?: number;
  readonly clock: { now(): number };
}

export interface McpAdapter extends PreparingConnectorAdapter {
  /** The tools the server has now, for a person who chooses among them. */
  tools(scope: TenantScope, connector: ConnectorDef): Promise<readonly ToolDefinition[]>;
}

const LIST_MS = 15_000;
const SETTINGS = ['tools', 'auth', 'runAs', 'audience'];
const PROTOCOL_HEADERS: readonly string[] = ['mcp-session-id', 'mcp-protocol-version'];

function approvedTool(connector: ConnectorDef, call: ConnectorCall): ApprovedTool {
  let tools: ReadonlyMap<string, ApprovedTool>;
  try {
    tools = readApprovedTools(connector);
  } catch {
    throw fail(ErrorCodes.BINDING_MISSING, 'connector_tools_invalid');
  }
  const tool = tools.get(call.operation);
  if (!tool) throw fail(ErrorCodes.BINDING_MISSING, 'tool_not_approved');
  if (tool.access === 'write' && call.access !== 'write') throw fail(ErrorCodes.FORBIDDEN, 'operation_is_a_write');
  if (tool.access === 'write' && connector.readOnly) throw fail(ErrorCodes.FORBIDDEN, 'connector_read_only');
  return tool;
}

function argumentsOf(tool: ApprovedTool, call: ConnectorCall): JsonObject {
  if (!isRecord(call.params)) throw fail(ErrorCodes.VALIDATION_FAILED, 'params_invalid');
  // The gateway's own key, whatever the mapping put there.
  return tool.idempotencyArgument === undefined || call.idempotencyKey === undefined ? call.params : { ...call.params, [tool.idempotencyArgument]: call.idempotencyKey };
}

/** The result of the call as a value. A tool that says it failed has not said what it did before. */
function resultOf(result: JsonObject, write: boolean): ReturnType<typeof valueOfResult> {
  if (result['isError'] === true) throw write ? fail(ErrorCodes.OUTCOME_UNKNOWN, 'tool_failed') : fail(ErrorCodes.VALIDATION_FAILED, 'tool_failed');
  try {
    return valueOfResult(result);
  } catch (error) {
    throw write ? completed(reasonOf(error)) : error;
  }
}

type Connect = (ms: number, signal?: AbortSignal) => Promise<Session>;

/** Opens sessions with the server at the connector's address, and no other. Nothing is sent before the address and the credentials are checked. */
async function connectorOf({ outbound, secrets, clock, maxResponseBytes = 2 * 1024 * 1024 }: McpOptions, scope: TenantScope, def: ConnectorDef, delegated?: ConnectorCall['delegated']): Promise<Connect> {
  if (Object.keys(def.settings).some((key) => !SETTINGS.includes(key)) || PROTOCOL_HEADERS.includes(authOf(def).header)) throw fail(ErrorCodes.BINDING_MISSING, 'connector_settings_invalid');
  const pinned = await outbound.check(tenantIdOf(scope), def.location);
  const headers = await credentials(secrets, scope, def, delegated ? { delegated } : {});
  return (ms, signal) => {
    const until = clock.now() + ms;
    return openSession({ outbound, pinned, headers, maxResponseBytes, left: () => until - clock.now(), signal });
  };
}

async function prepareCall(options: McpOptions, scope: TenantScope, def: ConnectorDef, call: ConnectorCall): Promise<PreparedCall> {
  const tool = approvedTool(def, call);
  const args = argumentsOf(tool, call);
  const connect = await connectorOf(options, scope, def, call.delegated);
  const open = async (signal?: AbortSignal): Promise<Session> => {
    const session = await connect(call.timeoutMs, signal);
    try {
      const now = (await listTools(session, options.crypto)).find(({ name }) => name === call.operation);
      if (!now) throw fail(ErrorCodes.BINDING_MISSING, 'tool_gone');
      if (now.digest !== tool.digest) throw fail(ErrorCodes.INTEGRITY_FAILED, 'tool_changed');
      return session;
    } catch (error) {
      await session.close();
      throw error;
    }
  };
  let ready: Session | undefined = await open(call.signal);
  return {
    async send(signal) {
      // A read that is tried again gets a session of its own, and the tool is looked at again.
      const session = ready ?? (await open(signal));
      ready = undefined;
      try {
        const result = await session.request('tools/call', { name: call.operation, arguments: args }, signal);
        return { data: resultOf(result, tool.access === 'write'), truncated: false };
      } finally {
        await session.close();
      }
    },
    async release() {
      const session = ready;
      ready = undefined;
      await session?.close();
    },
  };
}

export function createMcpAdapter(options: McpOptions): McpAdapter {
  const { crypto, clock } = options;
  async function tools(scope: TenantScope, def: ConnectorDef): Promise<readonly ToolDefinition[]> {
    const session = await (await connectorOf(options, scope, def))(LIST_MS);
    try {
      return await listTools(session, crypto);
    } finally {
      await session.close();
    }
  }

  return {
    kind: 'mcp',
    supportsWrite: true,
    carriesDelegated: true,
    reachesOut: true,
    prepare: (scope, def, call) => prepareCall(options, scope, def, call),
    tools,
    invoke: async (scope, def, call) => (await prepareCall(options, scope, def, call)).send(call.signal),
    async discover(_scope, def) {
      return [...readApprovedTools(def)].map(([name, { access }]) => ({ name, access, inputs: [], outputs: [] }));
    },
    async health(scope, def) {
      const started = clock.now();
      const seen = async (): Promise<string> => `${(await tools(scope, def)).length} tools`;
      const [ok, detail] = await seen().then((text) => [true, text] as const, (error: unknown) => [false, isPlatformError(error) ? String(own(error.details, 'reason') ?? error.code) : 'unreachable'] as const);
      return { ok, latencyMs: Math.max(0, clock.now() - started), checkedAt: iso(clock.now()), detail };
    },
  };
}
