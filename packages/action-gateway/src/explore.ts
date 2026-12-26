/**
 * What a person needs while connecting a system, before anything of it is in force: the document
 * that describes it, the tools of a tool server, and one read of it to see what comes back. None
 * of these is a way around approval:
 *
 * - A credential is used only for a connection that a second person approved: same kind, same
 *   address, same credential. Otherwise one person could have a secret sent to an address they typed.
 * - Only an operation that reads is ever tried, and for a tool that is one a second person approved
 *   as reading, as it was then.
 * - Every address goes through the outbound guard like any other call.
 */
import { ErrorCodes, canonicalJson, isRegionAllowed, tenantIdOf, type ActionBinding, type ActionDef, type ActorRef, type ConnectorAdapter, type ConnectorDef, type JsonObject, type JsonValue, type Tenant, type TenantScope } from '@ameen/kernel';
import { checkBinding, checkConnector, bindingMasks } from './bindings.js';
import { digestOf, fail, invalid, iso, isRecord, own } from './common.js';
import { readOperations } from './connectors/rest-request.js';
import { canPrepare } from './connectors/types.js';
import { finish } from './execute.js';
import { checkMaskedSources } from './hidden.js';
import { MAX_DOCUMENT_CHARS } from './import/openapi.js';
import type { ProposedAccess } from './import/operations.js';
import { readTools } from './import/tools.js';
import { applyMapping, compileMapping } from './mapping.js';
import { compileMasks } from './mask.js';
import type { McpAdapter } from './mcp/adapter.js';
import { readApprovedTools } from './mcp/tools.js';
import type { Outbound } from './outbound/guard.js';
import type { Registry } from './registry.js';
import type { Deps } from './types.js';
import { checkArguments } from './validate.js';

/** One name in an answer, with the kind of value under it. No value. */
export interface SeenField {
  readonly pointer: string;
  readonly type: 'text' | 'number' | 'yes_no' | 'nothing' | 'other';
}

export interface Trial {
  /** As a customer's request would get it: mapped and masked. */
  readonly result: JsonValue;
  /** What the system's answer holds, by name, so that a person can choose from it. */
  readonly fields: readonly SeenField[];
}

export interface TrialInput {
  readonly tenant: Tenant;
  /** The connection as it is drafted, with the operation in it. */
  readonly connector: unknown;
  readonly action: ActionDef;
  readonly binding: unknown;
  readonly args: JsonObject;
  /** What the import made of the operation before anybody said otherwise. */
  readonly proposed?: ProposedAccess;
  /** Whose data is read. */
  readonly customerId?: string;
  readonly by: ActorRef;
}

export interface Explorer {
  /** The text at an address. No credential is sent. */
  document(scope: TenantScope, url: string): Promise<string>;
  /** The tools of the server a drafted connection names. */
  tools(scope: TenantScope, connector: unknown): Promise<ReturnType<typeof readTools>>;
  /** Whether a drafted connection is the one in force: same kind, address, region and credential. */
  inForce(scope: TenantScope, connector: unknown): Promise<boolean>;
  /** Refuses a connection or a binding that could not be stored as a proposal, without storing it. */
  check(connector: unknown, bindings: readonly unknown[]): void;
  /** Operations of a connection that are left out of use, with the reason. `validation_failed` when none can be read. */
  findings(connector: ConnectorDef): readonly { readonly operation: string; readonly code: string }[];
  /** Reads once through a drafted binding. */
  read(scope: TenantScope, input: TrialInput): Promise<Trial>;
}

export interface ExplorerParts {
  readonly connectors: Registry<ConnectorDef>;
  readonly adapters: ReadonlyMap<string, ConnectorAdapter>;
  readonly outbound: Outbound | undefined;
}

const DOCUMENT_MS = 15_000;
const TRIAL_MS = 15_000;
const MAX_SEEN = 200;

/** What makes a connection the one that was approved. Its operations and its display name are not part of that. */
const identityOf = ({ id, kind, location, region, credentialRef, settings }: ConnectorDef): string => canonicalJson({ id, kind, location, region, credentialRef: credentialRef ?? null, auth: (own(settings, 'auth') ?? null) as JsonValue, runAs: (own(settings, 'runAs') ?? null) as JsonValue, audience: (own(settings, 'audience') ?? null) as JsonValue });

function seenIn(answer: JsonValue): readonly SeenField[] {
  const found = new Map<string, SeenField['type']>();
  const visit = (value: unknown, pointer: string, level: number): void => {
    if (found.size >= MAX_SEEN || level > 8) return;
    if (Array.isArray(value)) (value as unknown[]).slice(0, 20).forEach((item) => visit(item, `${pointer}/*`, level + 1));
    else if (isRecord(value)) for (const [name, item] of Object.entries(value).slice(0, MAX_SEEN)) visit(item, `${pointer}/${name.slice(0, 64).replace(/~/g, '~0').replace(/\//g, '~1')}`, level + 1);
    else {
      const type = typeof value === 'string' ? 'text' : typeof value === 'number' ? 'number' : typeof value === 'boolean' ? 'yes_no' : value === null ? 'nothing' : 'other';
      if (!found.has(pointer) || found.get(pointer) === 'nothing') found.set(pointer, type);
    }
  };
  visit(answer, '', 0);
  return [...found].map(([pointer, type]) => ({ pointer, type }));
}

/** Refuses anything but a read that may be tried: a GET that nothing in its description speaks against, or a tool or an operation that was approved as reading. */
function checkReads(draft: ConnectorDef, active: ConnectorDef, operation: string, proposed: ProposedAccess | undefined): void {
  if (draft.kind === 'mcp') {
    const [wanted, approved] = [readApprovedTools(draft).get(operation), readApprovedTools(active).get(operation)];
    if (approved?.access !== 'read' || approved.digest !== wanted?.digest) throw fail(ErrorCodes.FORBIDDEN, 'trial_needs_an_approved_read');
    return;
  }
  const wanted = readOperations(draft).get(operation);
  if (wanted?.access === 'read' && wanted.method === 'GET' && proposed === 'read') return;
  const approved = readOperations(active).get(operation);
  if (wanted?.access !== 'read' || approved === undefined || canonicalJson(approved) !== canonicalJson(wanted)) throw fail(ErrorCodes.FORBIDDEN, 'trial_needs_an_approved_read');
}

function findingsOf(connector: ConnectorDef): ReturnType<Explorer['findings']> {
  const found: { readonly operation: string; readonly code: string }[] = [];
  if (connector.kind === 'rest') readOperations(connector, (operation) => void found.push({ operation, code: 'operation_header_refused' }));
  return found;
}

export function createExplorer(deps: Deps, { connectors, adapters, outbound }: ExplorerParts): Explorer {
  const approved = async (scope: TenantScope, draft: ConnectorDef): Promise<ConnectorDef | undefined> => {
    const active = await connectors.active(scope, draft.id);
    return active?.state === 'approved' && active.value.enabled && identityOf(active.value) === identityOf(draft) ? active.value : undefined;
  };
  return Object.freeze({
    async document(scope: TenantScope, url: string) {
      if (!outbound) throw fail(ErrorCodes.UNAVAILABLE, 'no_outbound');
      const pinned = await outbound.check(tenantIdOf(scope), url);
      const reply = await outbound.send(pinned, { method: 'GET', headers: { accept: 'application/json' }, maxResponseBytes: MAX_DOCUMENT_CHARS, timeoutMs: DOCUMENT_MS });
      if (reply.status !== 200) throw fail(ErrorCodes.UNAVAILABLE, 'document_not_served', { status: reply.status });
      return new TextDecoder().decode(reply.body);
    },
    async tools(scope: TenantScope, connector: unknown) {
      const draft = checkConnector(deps, connector);
      const adapter = adapters.get('mcp') as McpAdapter | undefined;
      if (draft.kind !== 'mcp' || !adapter?.tools) throw invalid('connector_not_a_tool_server');
      if (draft.credentialRef !== undefined && !(await approved(scope, draft))) throw fail(ErrorCodes.CREDENTIAL_MISSING, 'connection_not_approved');
      return readTools(await adapter.tools(scope, draft));
    },
    inForce: async (scope: TenantScope, connector: unknown) => (await approved(scope, checkConnector(deps, connector))) !== undefined,
    findings: findingsOf,
    check(connector: unknown, bindings: readonly unknown[]) {
      const draft = checkConnector(deps, connector);
      if (draft.kind === 'mcp') readApprovedTools(draft);
      const refused = new Set(findingsOf(draft).map(({ operation }) => operation));
      for (const binding of bindings) if (refused.has(checkBinding(deps, binding, ['tenant']).target.operation ?? '')) throw invalid('operation_header_refused');
    },
    read: (scope: TenantScope, input: TrialInput) => tryRead(deps, approved, adapters, scope, input),
  } satisfies Explorer);
}

async function tryRead(deps: Deps, approved: (scope: TenantScope, draft: ConnectorDef) => Promise<ConnectorDef | undefined>, adapters: ExplorerParts['adapters'], scope: TenantScope, input: TrialInput): Promise<Trial> {
  const { action, tenant, by, customerId } = input;
  const draft = checkConnector(deps, input.connector);
  const binding: ActionBinding = checkBinding(deps, input.binding, ['tenant']);
  const active = await approved(scope, draft);
  if (!active) throw fail(ErrorCodes.CREDENTIAL_MISSING, 'connection_not_approved');
  const operation = binding.target.operation ?? '';
  if (action.access !== 'read' || binding.target.ref !== draft.id || binding.actionId !== action.id) throw fail(ErrorCodes.FORBIDDEN, 'trial_only_reads');
  checkReads(draft, active, operation, input.proposed);
  // Nobody is signed in here, so there is no caller to run as.
  if (own(draft.settings, 'runAs') !== undefined || own(binding.settings, 'runAs') !== undefined) throw fail(ErrorCodes.CREDENTIAL_MISSING, 'trial_has_no_caller');
  if (!isRegionAllowed(tenant.residency, draft.region)) throw fail(ErrorCodes.RESIDENCY_VIOLATION, 'connector_region_not_allowed');
  const adapter = adapters.get(draft.kind);
  if (!adapter || !canPrepare(adapter)) throw fail(ErrorCodes.BINDING_MISSING, 'connector_kind_unsupported');
  const checked = checkArguments(action, input.args, customerId === undefined ? { authLevel: 'anonymous' } : { id: customerId, authLevel: 'authenticated' }, deps.limits);
  if (!checked.ok) throw fail(checked.code, checked.reason);
  const [resultMapping, masks] = [compileMapping(binding.resultMapping), [...compileMasks(action.resultMasking), ...bindingMasks(binding)]];
  checkMaskedSources(resultMapping, masks);
  const params = applyMapping(compileMapping(binding.argumentMapping), checked.args);
  // On record before it is sent: a person read what a system holds, outside any conversation.
  await deps.ledger.append(scope, { type: 'action.trial.read', actor: by, subject: `connector:${draft.id}`, data: { operation, arguments: deps.crypto.formatDigest(digestOf(deps.crypto, checked.args)) }, occurredAt: iso(deps.clock.now()) });
  const prepared = await adapter.prepare(scope, draft, { operation, access: 'read', params, timeoutMs: TRIAL_MS });
  const { data } = await prepared.send(undefined);
  return { result: finish(deps, { resultMapping, masks, schema: action.resultSchema }, data).result, fields: seenIn(data) };
}
