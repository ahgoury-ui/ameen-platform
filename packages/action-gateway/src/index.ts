/**
 * The action gateway: the only way an action reaches a system. A request goes through argument
 * checks, the policy decision, confirmation where one is asked, binding resolution, an executor,
 * result mapping and masking, and every stage that ends a request writes a receipt.
 */
import {
  DEFAULT_SECRET_SCHEMES,
  createIdGenerator,
  cryptoRegistry,
  systemClock,
  type ActionBinding,
  type ActionExecutor,
  type ActionGatewayPort,
  type AuditLedgerPort,
  type Clock,
  type ConnectorAdapter,
  type ConnectorDef,
  type CryptoRegistry,
  type DataSubjectSource,
  type DecisionFactsPort,
  type ErasurePort,
  type ExecutorKind,
  type IdGenerator,
  type IdentityPort,
  type PackRegistryPort,
  type PolicyPort,
  type SecretsPort,
  type StoragePort,
  type TelemetryPort,
} from '@ameen/kernel';
import { BINDINGS, BINDING_KIND, CONNECTORS, CONNECTOR_KIND, checkBinding, checkConnector } from './bindings.js';
import { createBreaker } from './breaker.js';
import { runtimeWait, type Wait } from './common.js';
import { handleConfirmation } from './confirm.js';
import { createFilesAdapter, csvReader, type FileAccess, type SheetReader } from './connectors/files.js';
import { createRestAdapter } from './connectors/rest.js';
import { POSTGRES, SQL_SERVER, createSqlAdapter, type SqlClientFactory } from './connectors/sql.js';
import type { Parts } from './execute.js';
import { createConnectorExecutor, createFixtureExecutor, createPackExecutor, stagedFrom } from './executors.js';
import type { Outbound } from './outbound/guard.js';
import { createExplorer, type Explorer } from './explore.js';
import { createMcpAdapter } from './mcp/adapter.js';
import { createHeld, type HeldActions } from './held.js';
import { handleRequest } from './pipeline.js';
import { actionsSource, unfinishedSource } from './personal.js';
import { lookupRequest } from './requests.js';
import { createRegistry, type ApprovalKind, type Registry } from './registry.js';
import { DEFAULT_LIMITS, type Deps, type FixtureSource, type GatewayLimits, type HookLookup, type PackHook, type StagedExecutor } from './types.js';
import { createUnfinished, type UnfinishedWrites } from './unfinished.js';
import { withdrawRequest } from './withdraw.js';

/** The connectors that are built in, and what each needs before it is offered. */
export interface ConnectorOptions {
  /** The outbound guard. Without it there is no REST connector, no tool server and no database connector. */
  readonly outbound?: Outbound;
  /** Opens PostgreSQL connections; `createPgClientFactory()` uses the optional `pg` package. */
  readonly postgres?: SqlClientFactory;
  /** Opens SQL Server connections. This package ships no driver for it. */
  readonly sqlServer?: SqlClientFactory;
  /** The operator's directory of tenant files. Without it there is no CSV or Excel connector. */
  readonly filesRoot?: string;
  /** Reads a workbook. This package ships no parser for it. */
  readonly excel?: SheetReader;
  readonly fileAccess?: FileAccess;
  readonly maxFileBytes?: number;
  readonly maxRows?: number;
  /** Further adapters, by their kind. One of a built-in kind replaces the built-in. */
  readonly adapters?: readonly ConnectorAdapter[];
}

export interface ActionGatewayOptions {
  readonly storage: Pick<StoragePort, 'kv' | 'documents'>;
  readonly ledger: Pick<AuditLedgerPort, 'writeReceipt' | 'append'>;
  readonly policy: PolicyPort;
  readonly packs: Pick<PackRegistryPort, 'action' | 'defaultBinding'>;
  readonly identity?: Pick<IdentityPort, 'authorize' | 'exchangeCustomerToken'>;
  readonly secrets?: SecretsPort;
  readonly fixtures?: FixtureSource;
  readonly connectors?: ConnectorOptions;
  /** Pack hooks, by the id a binding names: a lookup that is asked with the tenant, or a map that is the same for every tenant. */
  readonly hooks?: Readonly<Record<string, PackHook>> | HookLookup;
  /** Executors of further kinds, or one for tool servers in place of the one built in. The other built-in kinds cannot be replaced. */
  readonly executors?: readonly ActionExecutor[];
  readonly clock?: Clock;
  readonly crypto?: CryptoRegistry;
  readonly ids?: IdGenerator;
  readonly wait?: Wait;
  readonly limits?: Partial<GatewayLimits>;
  /** The secret schemes a binding or a connector may name. Default: the kernel's (`env`, `file`); the server passes those of its secret stores. */
  readonly secretSchemes?: readonly string[];
  readonly telemetry?: TelemetryPort;
  /** Keeps a request that is under way from keeping anything about a customer who was erased meanwhile. The server always gives it. */
  readonly erasures?: ErasurePort;
  /** Remembers what policy was asked, so that a change of rules can be tried on it. The server always gives it. */
  readonly facts?: DecisionFactsPort;
}

export interface ActionGateway extends ActionGatewayPort {
  /** A tenant's own bindings. One takes effect through an approved change of kind `action.binding.activate`. */
  readonly bindings: Registry<ActionBinding>;
  /** A tenant's connectors. One takes effect through an approved change of kind `action.connector.activate`. */
  readonly connectors: Registry<ConnectorDef>;
  /** For a person who connects a system: its document, its tools, and a read to see what comes back. */
  readonly explore: Explorer;
  /** Actions that wait for a second person. */
  readonly held: HeldActions;
  /** Writes whose outcome nobody knows. */
  readonly unfinished: UnfinishedWrites;
  /** What the gateway keeps about customers, for the register of their requests. */
  readonly personal: readonly DataSubjectSource[];
  /** For the composition root to register with the policy module's approvals. */
  readonly changeKinds: readonly ApprovalKind[];
}

function limitsOf(given: Partial<GatewayLimits> | undefined): GatewayLimits {
  const limits = { ...DEFAULT_LIMITS };
  for (const [name, value] of Object.entries(given ?? {})) {
    if (!Object.hasOwn(DEFAULT_LIMITS, name) || typeof value !== 'number' || !Number.isFinite(value) || value < 0) throw new TypeError(`action gateway: limit ${name} is not usable`);
    (limits as Record<string, number>)[name] = value;
  }
  return Object.freeze(limits);
}

function adaptersOf(deps: Deps, options: ConnectorOptions): ReadonlyMap<string, ConnectorAdapter> {
  const adapters = new Map<string, ConnectorAdapter>();
  const add = (adapter: ConnectorAdapter): unknown => adapters.set(adapter.kind, adapter);
  const { outbound, filesRoot } = options;
  const { clock, secrets } = deps;
  const maxRows = options.maxRows ?? 1000;
  if (outbound) {
    add(createRestAdapter({ outbound, secrets, maxResponseBytes: deps.limits.maxResultBytes, clock }));
    add(createMcpAdapter({ outbound, secrets, crypto: deps.crypto, clock }));
    if (options.postgres) add(createSqlAdapter({ dialect: POSTGRES, connect: options.postgres, outbound, secrets, maxRows, clock }));
    if (options.sqlServer) add(createSqlAdapter({ dialect: SQL_SERVER, connect: options.sqlServer, outbound, secrets, maxRows, clock }));
  }
  if (filesRoot !== undefined) {
    const shared = { root: filesRoot, maxBytes: options.maxFileBytes ?? 8 * 1024 * 1024, maxRows, clock, ...(options.fileAccess ? { access: options.fileAccess } : {}) };
    add(createFilesAdapter({ ...shared, kind: 'csv', extensions: ['.csv'], reader: csvReader }));
    if (options.excel) add(createFilesAdapter({ ...shared, kind: 'excel', extensions: ['.xlsx'], reader: options.excel }));
  }
  for (const adapter of options.adapters ?? []) add(adapter);
  return adapters;
}

function lookupOf(hooks: Readonly<Record<string, PackHook>> | HookLookup): HookLookup {
  if (typeof hooks === 'function') return hooks;
  const known = new Map(Object.entries(hooks));
  return async (_scope, ref) => known.get(ref);
}

export function createActionGateway(options: ActionGatewayOptions): ActionGateway {
  const deps: Deps = Object.freeze({
    storage: options.storage,
    ledger: options.ledger,
    policy: options.policy,
    packs: options.packs,
    identity: options.identity,
    secrets: options.secrets,
    fixtures: options.fixtures,
    clock: options.clock ?? systemClock,
    crypto: options.crypto ?? cryptoRegistry,
    ids: options.ids ?? createIdGenerator(),
    wait: options.wait ?? runtimeWait,
    limits: limitsOf(options.limits),
    secretSchemes: Object.freeze([...(options.secretSchemes ?? DEFAULT_SECRET_SCHEMES)]),
    telemetry: options.telemetry,
    erasures: options.erasures,
    facts: options.facts,
  });
  const bindings = createRegistry<ActionBinding>(deps, { name: 'binding', collection: BINDINGS, kind: BINDING_KIND, idOf: (binding) => binding.actionId, check: (value) => checkBinding(deps, value, ['tenant']) });
  const connectors = createRegistry<ConnectorDef>(deps, { name: 'connector', collection: CONNECTORS, kind: CONNECTOR_KIND, idOf: (connector) => connector.id, check: (value) => checkConnector(deps, value) });
  const breaker = createBreaker(deps.clock, deps.limits.breakerFailures, deps.limits.breakerOpenMs);
  const executors = new Map<ExecutorKind, StagedExecutor>();
  const adapters = adaptersOf(deps, options.connectors ?? {});
  executors.set('mcp', createConnectorExecutor(deps, connectors, adapters, breaker, 'mcp'));
  for (const executor of options.executors ?? []) executors.set(executor.kind, stagedFrom(executor));
  executors.set('connector', createConnectorExecutor(deps, connectors, adapters, breaker));
  executors.set('pack', createPackExecutor(lookupOf(options.hooks ?? {})));
  executors.set('fixture', createFixtureExecutor(deps));
  const parts: Parts = { bindings, executors, breaker };
  return Object.freeze({
    request: (scope, request) => handleRequest(deps, parts, scope, request),
    confirm: (scope, submission) => handleConfirmation(deps, parts, scope, submission),
    lookup: (scope, query) => lookupRequest(deps, scope, query?.idempotencyKey),
    withdraw: (scope, request) => withdrawRequest(deps, scope, request),
    bindings,
    connectors,
    explore: createExplorer(deps, { connectors, adapters, outbound: options.connectors?.outbound }),
    held: createHeld(deps, parts),
    unfinished: createUnfinished(deps),
    personal: Object.freeze([unfinishedSource(deps), actionsSource(deps)]),
    changeKinds: Object.freeze([bindings.changeKind, connectors.changeKind]),
  } satisfies ActionGateway);
}

export { BINDING_KIND, CONNECTOR_KIND } from './bindings.js';
export { tightened } from './admission.js';
export { DUAL_CONTROL_PERMISSION } from './confirm.js';
export type { HeldAction, HeldActions } from './held.js';
export { REDACTED } from './mask.js';
export { SETTLE_PERMISSION, type SettleInput, type UnfinishedWrite, type UnfinishedWrites } from './unfinished.js';
export { DEFAULT_LIMITS } from './types.js';
export type { ExecutionContext, FixtureSource, GatewayLimits, HookLookup, PackHook, PreparedExecution, StagedExecutor } from './types.js';
export type { ApprovalKind, ApprovedEntry, Proposal, Registry } from './registry.js';
export type { Wait } from './common.js';
export { createOutbound } from './outbound/guard.js';
export type { AllowEntry, Outbound, OutboundOptions, OutboundRequest, Pinned, ResolvedAddress, Resolver, Transport, TransportReply, TransportRequest } from './outbound/guard.js';
export { createDnsResolver, createNodeTransport } from './outbound/node.js';
export { isPublicAddress } from './outbound/addresses.js';
export { createPgClientFactory } from './connectors/pg.js';
export { createRestAdapter } from './connectors/rest.js';
export { POSTGRES, SQL_SERVER, createSqlAdapter } from './connectors/sql.js';
export type { SqlClient, SqlClientFactory, SqlDialect, SqlTarget } from './connectors/sql.js';
export { createFilesAdapter, csvReader, nodeFileAccess } from './connectors/files.js';
export type { FileAccess, SheetReader } from './connectors/files.js';
export type { PreparedCall, PreparingConnectorAdapter } from './connectors/types.js';
export { createTokenExchanger } from './exchange.js';
export type { ExchangeRequest, TokenExchanger, TokenExchangerOptions, TokenService } from './exchange.js';
export type { Explorer, SeenField, Trial, TrialInput } from './explore.js';
export { readOpenApi } from './import/openapi.js';
export type { ImportedDocument } from './import/openapi.js';
export type { ImportedField, LeftOut } from './import/fields.js';
export type { ImportedOperation, ProposedAccess, SkippedOperation } from './import/operations.js';
export { shownText } from './import/fields.js';
