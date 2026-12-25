/**
 * The tools of a server, and which of them a tenant approved. A connector names each approved tool
 * with what it does (`read` or `write`, decided by a person and never taken from the server) and a
 * digest of its definition as it was when it was approved. A tool that is defined otherwise today
 * is another tool: it is not called until someone approved it again.
 */
import { ErrorCodes, type ActionAccess, type ConnectorDef, type CryptoRegistry, type JsonObject, type JsonValue } from '@ameen/kernel';
import { digestOf, fail, invalid, isRecord, own } from '../common.js';
import type { Session } from './session.js';

/** As a binding can name it. A tool called otherwise cannot be connected. */
export const TOOL_NAME = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const ARGUMENT = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const DIGEST = /^sha-256:[A-Za-z0-9_-]{43}$/;
export const MAX_TOOLS = 500;
const MAX_PAGES = 20;
const MAX_CURSOR = 1024;

export interface ApprovedTool {
  readonly access: ActionAccess;
  readonly digest: string;
  /** The argument that carries the idempotency key of a write, when the tool takes one. */
  readonly idempotencyArgument?: string;
}

/** A tool as its server describes it. Its words are data: for a person who decides, never for a model. */
export interface ToolDefinition {
  readonly name: string;
  readonly digest: string;
  readonly definition: JsonObject;
}

/** The tools a connector may use, by name. `validation_failed` when the list cannot be read. */
export function readApprovedTools(connector: ConnectorDef): ReadonlyMap<string, ApprovedTool> {
  const listed = own(connector.settings, 'tools');
  if (!isRecord(listed) || Object.keys(listed).length > MAX_TOOLS) throw invalid('tools_invalid');
  return new Map(Object.entries(listed).map(([name, value]) => {
    if (!TOOL_NAME.test(name) || !isRecord(value) || Object.keys(value).some((key) => !['access', 'digest', 'idempotencyArgument'].includes(key))) throw invalid('tools_invalid');
    const { access, digest, idempotencyArgument } = value;
    if ((access !== 'read' && access !== 'write') || typeof digest !== 'string' || !DIGEST.test(digest)) throw invalid('tools_invalid');
    if (idempotencyArgument !== undefined && (typeof idempotencyArgument !== 'string' || !ARGUMENT.test(idempotencyArgument) || access !== 'write')) throw invalid('tools_invalid');
    return [name, { access, digest, ...(idempotencyArgument === undefined ? {} : { idempotencyArgument }) }] as const;
  }));
}

/** Everything the server says about the tool, but for `_meta`, which is about the message and not the tool. */
export function toolDigest(crypto: CryptoRegistry, definition: JsonObject): string {
  const { _meta: _dropped, ...rest } = definition;
  return crypto.formatDigest(digestOf(crypto, rest));
}

/** Every tool of the server. Refused as a whole when two have one name, or when the list does not end. */
export async function listTools(session: Session, crypto: CryptoRegistry): Promise<readonly ToolDefinition[]> {
  const tools = new Map<string, ToolDefinition>();
  let cursor: JsonValue | undefined;
  for (let page = 0; ; page += 1) {
    if (page >= MAX_PAGES) throw fail(ErrorCodes.UNAVAILABLE, 'tool_list_too_long');
    const result = await session.request('tools/list', cursor === undefined ? {} : { cursor });
    const listed = result['tools'];
    if (!Array.isArray(listed)) throw fail(ErrorCodes.UNAVAILABLE, 'tool_list_invalid');
    for (const tool of listed as readonly JsonValue[]) {
      if (!isRecord(tool) || typeof tool['name'] !== 'string') throw fail(ErrorCodes.UNAVAILABLE, 'tool_list_invalid');
      const name = tool['name'];
      if (tools.has(name)) throw fail(ErrorCodes.UNAVAILABLE, 'tool_names_collide');
      if (tools.size >= MAX_TOOLS) throw fail(ErrorCodes.UNAVAILABLE, 'tool_list_too_long');
      tools.set(name, { name, digest: toolDigest(crypto, tool as JsonObject), definition: tool as JsonObject });
    }
    const next = result['nextCursor'];
    if (next === undefined || next === null) return [...tools.values()];
    if (typeof next !== 'string' || next.length > MAX_CURSOR || next === cursor) throw fail(ErrorCodes.UNAVAILABLE, 'tool_list_invalid');
    cursor = next;
  }
}
