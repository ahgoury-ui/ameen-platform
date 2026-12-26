/**
 * The executors: a tenant system through a connector, a pack hook, and demonstration data. Each
 * prepares first and refuses there whatever can be refused without calling anything: a connector
 * that is missing, disabled, read-only, outside the tenant's region or left alone by its circuit,
 * and a caller's credential that cannot be had.
 */
import { ErrorCodes, isPlatformError, isRegionAllowed, type ActionExecutor, type ConnectorAdapter, type ConnectorCall, type ConnectorDef, type DelegatedCredential, type TenantScope } from '@ameen/kernel';
import type { Breaker } from './breaker.js';
import { fail, isText, own } from './common.js';
import { canPrepare, carriesDelegated, type PreparedCall } from './connectors/types.js';
import type { Registry } from './registry.js';
import type { Deps, ExecutionContext, HookLookup, StagedExecutor } from './types.js';

/** The kind of connector that is a tool server. */
export const TOOL_SERVER = 'mcp';

const noCredential = (reason: string): Error => fail(ErrorCodes.CREDENTIAL_MISSING, reason);

/**
 * The credential of the caller for the connector's system, when the call must run as the caller.
 * Only the customer the action is for can lend an identity to it, in person or through the
 * customer's own agent. There is no fallback: without that credential the call does not happen.
 */
async function delegatedFor(deps: Deps, scope: TenantScope, context: ExecutionContext, connector: ConnectorDef, adapter: ConnectorAdapter): Promise<DelegatedCredential | undefined> {
  if (own(connector.settings, 'runAs') !== 'caller' && own(context.binding.settings, 'runAs') !== 'caller') return undefined;
  // An adapter that cannot send the caller's credential would send its own, or none. Neither is running as the caller.
  if (!carriesDelegated(adapter)) throw noCredential('adapter_cannot_run_as_caller');
  const audience = own(connector.settings, 'audience');
  const { principal, customer, tenant } = context;
  if (!isText(audience, 512)) throw noCredential('audience_missing');
  // A principal that was stored has no token: what comes back from storage is a text, not a secret.
  if (!principal || typeof principal.subjectToken?.reveal !== 'function') throw noCredential('no_caller_token');
  if (principal.tenantId !== tenant.id || typeof customer.id !== 'string' || customer.id === '') throw noCredential('caller_is_not_the_customer');
  const inPerson = principal.kind === 'customer' && principal.id === customer.id;
  const throughOwnAgent = principal.kind === 'external_agent' && principal.responsible?.kind === 'customer' && principal.responsible.id === customer.id;
  if (!inPerson && !throughOwnAgent) throw noCredential('caller_is_not_the_customer');
  if (!deps.identity) throw noCredential('no_identity');
  let credential: DelegatedCredential;
  try {
    credential = await deps.identity.exchangeCustomerToken(scope, principal, audience);
  } catch {
    throw noCredential('exchange_refused');
  }
  if (credential?.audience !== audience || typeof credential.token?.reveal !== 'function') throw noCredential('exchange_answer_invalid');
  return credential;
}

/**
 * An adapter that has only the kernel's contract cannot refuse before it sends, so it is asked
 * what the operation is before it is called. A read is never the way to an operation that writes,
 * whoever wrote the adapter, and an operation the adapter does not know is not called at all.
 */
async function checkDeclared(adapter: ConnectorAdapter, scope: TenantScope, connector: ConnectorDef, call: ConnectorCall): Promise<void> {
  let operations: Awaited<ReturnType<ConnectorAdapter['discover']>>;
  try {
    operations = await adapter.discover(scope, connector);
  } catch {
    throw fail(ErrorCodes.UNAVAILABLE, 'operations_unknown');
  }
  const declared = Array.isArray(operations) ? operations.find((operation) => operation?.name === call.operation) : undefined;
  if (!declared) throw fail(ErrorCodes.BINDING_MISSING, 'operation_missing');
  if (declared.access !== 'read' && call.access !== 'write') throw fail(ErrorCodes.FORBIDDEN, 'operation_is_a_write');
}

/** `prepare` of an adapter, or nothing for one that has only the kernel's contract. A system that did not answer there counts towards its circuit. */
async function prepareCall(adapter: ConnectorAdapter, scope: TenantScope, connector: ConnectorDef, call: ConnectorCall, silent: () => void): Promise<PreparedCall | undefined> {
  if (!canPrepare(adapter)) return void (await checkDeclared(adapter, scope, connector, call));
  try {
    return await adapter.prepare(scope, connector, call);
  } catch (error) {
    if (adapter.reachesOut === true && isPlatformError(error) && (error.code === ErrorCodes.TIMEOUT || error.code === ErrorCodes.UNAVAILABLE)) silent();
    throw error;
  }
}

/**
 * Tenant systems. A tool server is one too, but it is reached only by a binding that says so
 * (`mcp`), and such a binding reaches nothing else: what a second person approved as a tool is
 * never carried out as something of another kind.
 */
export function createConnectorExecutor(deps: Deps, connectors: Registry<ConnectorDef>, adapters: ReadonlyMap<string, ConnectorAdapter>, breaker: Breaker, kind: 'connector' | 'mcp' = 'connector'): StagedExecutor {
  return {
    kind,
    runsAsCaller: true,
    async prepare(scope, context) {
      const { action, binding, tenant } = context;
      const entry = await connectors.active(scope, binding.target.ref);
      if (!entry || entry.state !== 'approved') throw fail(ErrorCodes.BINDING_MISSING, 'connector_missing');
      const connector = entry.value;
      if ((connector.kind === TOOL_SERVER) !== (kind === 'mcp')) throw fail(ErrorCodes.BINDING_MISSING, 'connector_of_another_kind');
      if (!connector.enabled) throw fail(ErrorCodes.BINDING_MISSING, 'connector_disabled');
      const adapter = adapters.get(connector.kind);
      if (!adapter) throw fail(ErrorCodes.BINDING_MISSING, 'connector_kind_unsupported');
      // Whatever the binding says: a connector that is read-only, or of a kind that cannot write, takes no write.
      if (action.access === 'write' && (connector.readOnly || !adapter.supportsWrite)) throw fail(ErrorCodes.FORBIDDEN, 'connector_read_only');
      if (!isRegionAllowed(tenant.residency, connector.region)) throw fail(ErrorCodes.RESIDENCY_VIOLATION, 'connector_region_not_allowed');
      const circuit = `${tenant.id}:${connector.id}`;
      if (!breaker.allow(circuit)) throw fail(ErrorCodes.UNAVAILABLE, 'circuit_open');
      const delegated = await delegatedFor(deps, scope, context, connector, adapter);
      const call: ConnectorCall = { operation: binding.target.operation ?? '', access: action.access, params: context.params, idempotencyKey: context.idempotencyKey, timeoutMs: context.timeoutMs, ...(delegated ? { delegated } : {}) };
      const prepared = await prepareCall(adapter, scope, connector, call, () => breaker.failure(circuit));
      return {
        target: `${connector.kind}:${connector.id}${call.operation === '' ? '' : `/${call.operation}`}`,
        region: connector.region,
        circuit,
        run: async (signal) => (prepared ? await prepared.send(signal) : await adapter.invoke(scope, connector, { ...call, signal })).data,
        ...(prepared?.release ? { release: () => prepared.release?.() ?? Promise.resolve() } : {}),
      };
    },
  };
}

export function createPackExecutor(find: HookLookup): StagedExecutor {
  return {
    kind: 'pack',
    async prepare(scope, context) {
      const hook = await find(scope, context.binding.target.ref);
      if (!hook) throw fail(ErrorCodes.BINDING_MISSING, 'hook_missing');
      const { action, args, params, actor, customer, idempotencyKey } = context;
      return { target: `pack:${context.binding.target.ref}`, run: (signal) => hook(scope, { action, args, params, actor, customer, idempotencyKey, signal }) };
    },
  };
}

/** Demonstration data. The tenant's mode is checked here again: this executor answers for no live tenant, however it was reached. */
export function createFixtureExecutor(deps: Deps): StagedExecutor {
  return {
    kind: 'fixture',
    async prepare(scope, context) {
      const { binding, tenant, args } = context;
      if (tenant.mode !== 'demo') throw fail(ErrorCodes.BINDING_MISSING, 'fixture_for_live_tenant');
      const data = await deps.fixtures?.get(scope, binding.target.ref, binding.target.operation, args);
      if (data === undefined) throw fail(ErrorCodes.BINDING_MISSING, 'fixture_missing');
      return { target: `fixture:${binding.target.ref}`, run: async () => structuredClone(data) };
    },
  };
}

/** An executor that has only the kernel's contract, such as one a later package adds: it has no separate first step. */
export function stagedFrom(executor: ActionExecutor): StagedExecutor {
  return {
    kind: executor.kind,
    async prepare(scope, context) {
      const { tenant: _tenant, principal: _principal, params, ...rest } = context;
      return { target: `${executor.kind}:${context.binding.target.ref}`, run: async (signal) => (await executor.execute(scope, { ...rest, args: params, signal })).data };
    },
  };
}
