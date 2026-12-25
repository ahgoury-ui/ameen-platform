/**
 * The sandbox behind the wizard: a whole platform in memory, made for one request and forgotten
 * after it, with nothing in it but one draft. It is given no outbound guard, no secrets, no model
 * and no store of the deployment, so there is no way from here to a real system, to a customer or
 * to the tenant's own counters and ledger. Every system answers with what the draft says it might.
 */
import { createActionGateway, type ActionGateway, type PreparedCall, type PreparingConnectorAdapter } from '@ameen/action-gateway';
import { createAgentRuntime, type AgentRuntime } from '@ameen/agent-runtime';
import { SANDBOX_CUSTOMER, type SandboxInput, type SandboxPort, type SandboxReply, type SandboxTurn } from '@ameen/control-plane';
import { ErrorCodes, PlatformError, cryptoRegistry, isoTimestamp, tenantScope, type Clock, type ConnectorCall, type ConnectorDef, type JsonObject, type JsonValue, type Principal, type TurnInput, type TurnResponse } from '@ameen/kernel';
import { createPackRegistry, type LoadedPack } from '@ameen/packs';
import { createPolicy } from '@ameen/policy';
import { MemoryStore } from '@ameen/store';
import { createLocalSigner, createTrust, type LedgerSigner } from '@ameen/trust';
import { makeSigningKeys } from './secrets.js';

export interface SandboxDeps {
  readonly packs: readonly LoadedPack[];
  readonly clock: Clock;
  readonly secretSchemes: readonly string[];
  readonly defaultTimeoutMs: number;
}

interface World {
  readonly gateway: ActionGateway;
  readonly runtime: AgentRuntime;
  /** What was sent to the made-up systems, in order. */
  readonly calls: { readonly system: string; readonly sent: JsonObject }[];
}

const SESSION = 'sandbox';

/** A system that is not there: it takes a call, notes it and gives the made-up answer. */
function adapterFor(kind: string, input: SandboxInput, calls: World['calls']): PreparingConnectorAdapter {
  const prepare = async (_scope: unknown, connector: ConnectorDef, call: ConnectorCall): Promise<PreparedCall> => {
    const system = `${connector.id}/${call.operation}`;
    if (!Object.hasOwn(input.samples, system)) throw new PlatformError(ErrorCodes.UNAVAILABLE, 'sandbox: this system is not part of the draft');
    return {
      async send() {
        calls.push({ system, sent: call.params });
        return { data: structuredClone(input.samples[system]) as JsonValue, truncated: false };
      },
    };
  };
  return {
    kind, supportsWrite: true, prepare,
    invoke: async (scope, connector, call) => (await prepare(scope, connector, call)).send(undefined),
    discover: async () => [],
    health: async () => ({ ok: true, latencyMs: 0, checkedAt: new Date(0).toISOString() }),
  };
}

/** Puts the draft in force in here, by the ways that also hold outside, without the two people. */
async function furnish(gateway: ActionGateway, policy: ReturnType<typeof createPolicy>, input: SandboxInput, by: Principal): Promise<void> {
  const scope = tenantScope(input.tenant.id);
  const appliedBy = { kind: by.kind, id: by.id };
  for (const connector of input.connectors) {
    const { payload } = await gateway.connectors.propose(scope, connector, by);
    await gateway.connectors.changeKind.apply(scope, { id: 'sandbox', subject: gateway.connectors.changeKind.subjectOf(payload), payload, appliedBy });
  }
  for (const binding of input.bindings) {
    const { payload } = await gateway.bindings.propose(scope, binding, by);
    await gateway.bindings.changeKind.apply(scope, { id: 'sandbox', subject: gateway.bindings.changeKind.subjectOf(payload), payload, appliedBy });
  }
  if (input.rules === null) return;
  const { version } = await policy.ruleSets.store(scope, input.rules, by);
  await policy.ruleSets.bootstrap(scope, version, by);
}

export function createSandbox({ packs, clock, secretSchemes, defaultTimeoutMs }: SandboxDeps): SandboxPort {
  let signer: LedgerSigner | undefined;

  async function worldOf(input: SandboxInput): Promise<World> {
    const { storage } = new MemoryStore({ clock });
    signer ??= createLocalSigner(makeSigningKeys('sandbox'));
    const { ledger } = createTrust({ storage, signer, clock });
    const by: Principal = { kind: 'staff', id: 'sandbox', tenantId: input.tenant.id, authLevel: 'authenticated', roles: [], scopes: [], authenticatedAt: isoTimestamp(clock) };
    // Nobody is asked for a permission in here: whoever may use the sandbox was asked before it was made.
    const identity = { authorize: async () => undefined };
    const policy = createPolicy({ storage, ledger, identity: identity as never, clock });
    const digest = cryptoRegistry.formatDigest(cryptoRegistry.hash('sha-256', JSON.stringify(input.overlay)));
    const registry = createPackRegistry({ packs, installed: async () => input.tenant.packIds, overlays: { active: async (_scope, pack) => (pack === input.overlay.pack ? { overlay: input.overlay, digest } : undefined) }, defaultTimeoutMs });
    const calls: World['calls'] = [];
    const gateway = createActionGateway({
      storage, ledger, policy: policy.engine, packs: registry, clock, hooks: registry.hooks, fixtures: registry.fixtures, secretSchemes, identity: identity as never,
      connectors: { adapters: ['rest', 'mcp'].map((kind) => adapterFor(kind, input, calls)) }, limits: { defaultTimeoutMs },
    });
    await furnish(gateway, policy, input, by);
    const runtime = createAgentRuntime({ storage, ledger, packs: registry, actions: gateway, clock, platformMode: () => 'normal', wording: 'template' });
    return { gateway, runtime, calls };
  }

  /** What a turn sends: a text, or the press on the button of the question that stands. */
  function inputFor(turn: SandboxTurn, last: TurnResponse | undefined): TurnInput {
    if ('text' in turn) return { kind: 'text', text: turn.text };
    const button = last?.ui.flatMap(({ actions }) => actions ?? []).find(({ kind }) => kind === (turn.confirm ? 'confirm' : 'cancel'));
    if (!button) throw new PlatformError(ErrorCodes.VALIDATION_FAILED, 'sandbox: nothing waits for a yes or a no');
    return { kind: 'ui_action', actionId: button.id, ...(button.value === undefined ? {} : { value: button.value }) };
  }

  return Object.freeze({
    async chat(input, { turns, locale, signedIn }) {
      const { runtime, calls } = await worldOf(input);
      const scope = tenantScope(input.tenant.id);
      const customer = signedIn ? ({ id: SANDBOX_CUSTOMER, authLevel: 'authenticated' } as const) : ({ authLevel: 'anonymous' } as const);
      const replies: SandboxReply[] = [];
      let last: TurnResponse | undefined;
      for (const turn of turns) {
        const before = calls.length;
        last = await runtime.run(scope, { tenantId: input.tenant.id, sessionId: SESSION, customer, channel: { kind: 'web' }, locale, input: inputFor(turn, last), receivedAt: isoTimestamp(clock) });
        replies.push({ text: last.text, ui: last.ui, asksToConfirm: last.ui.some(({ actions }) => actions?.some(({ kind }) => kind === 'confirm')), ran: calls.slice(before) });
      }
      return replies;
    },
    async preview(input, { action, args }) {
      const { gateway } = await worldOf(input);
      const [connector, binding] = [input.connectors[0], input.bindings.find(({ actionId }) => actionId === action.id)];
      return gateway.explore.read(tenantScope(input.tenant.id), { tenant: input.tenant, connector, binding, action, args, customerId: SANDBOX_CUSTOMER, by: { kind: 'system', id: 'sandbox' } });
    },
  } satisfies SandboxPort);
}
