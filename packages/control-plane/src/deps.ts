/** What the control plane is given by the composition root. It constructs none of it. */
import type { ActionGateway } from '@ameen/action-gateway';
import type { AgentRuntime, RuntimeMode } from '@ameen/agent-runtime';
import type { Examine, ModelLifecycle } from '@ameen/evals';
import type { Identity } from '@ameen/identity';
import type { ActorRef, AuditLedgerPort, BillingPort, Clock, CryptoRegistry, JsonObject, LocalizedText, PlatformScope, Principal, StoragePort, Tenant, TenantScope, WriteCondition } from '@ameen/kernel';
import type { Knowledge } from '@ameen/knowledge';
import type { ModelGateway } from '@ameen/model-gateway';
import type { LoadedPack, Overlays, PackRegistry } from '@ameen/packs';
import type { DecisionFacts, Policy } from '@ameen/policy';
import type { StoreAdapter } from '@ameen/store';
import type { Metering } from './metering/index.js';
import type { Frameworks } from './evidence/frameworks.js';
import type { SandboxPort } from './connect/sandbox.js';
import type { LedgerSigner, Trust } from '@ameen/trust';
import type { SignUp } from './trials/settings.js';

/** The settings of a tenant's web channel, kept by the server. Its content is the server's business. */
export interface WebSettingsPort {
  get(scope: TenantScope): Promise<object>;
  read(scope: TenantScope): Promise<{ readonly settings: object; readonly version: number }>;
  set(scope: TenantScope, settings: never, by: Principal, over?: WriteCondition): Promise<object>;
}

/** The export of a tenant's security events to its own SIEM, kept and carried out by the server. */
export interface SecurityExportPort {
  /** What is set, over which version, and how the delivery stands. It names a place for a secret and holds none. */
  view(scope: TenantScope): Promise<{ readonly settings: object | null; readonly version: number }>;
  /** The settings as they would be kept. Refuses what could never work for this tenant. */
  check(scope: TenantScope, value: unknown): object;
  /** `null` switches it off. */
  set(scope: TenantScope, value: JsonObject | null, by: { readonly actor: ActorRef; readonly changeId: string; readonly replaces: number }): Promise<void>;
}

/** A way for customers that passes through another company, kept and carried out by the server. */
export interface ChannelPort {
  readonly settings: {
    /** Names places for secrets and holds none. */
    view(scope: TenantScope): Promise<{ readonly on: boolean; readonly settings: object | null; readonly version: number }>;
    /** The settings as they would be kept. Refuses what could never work for this tenant. */
    check(scope: TenantScope, value: unknown): object;
    set(scope: TenantScope, value: unknown, by: { readonly actor: ActorRef; readonly changeId: string; readonly replaces: number }): Promise<void>;
    /** At once. Says whether it was on. */
    off(scope: TenantScope, by: { readonly actor: ActorRef; readonly reason: string }): Promise<boolean>;
  };
  /** What passes through another company from then on, in words: it is what the second person approves. */
  readonly passes: LocalizedText;
  /** Where that depends on what is set: the words for these settings. */
  passesFor?(settings: unknown): LocalizedText;
}

/** The channel by which customers write from WhatsApp. */
export interface WhatsAppPort extends ChannelPort {
  /** Where the provider brings what customers write, below the address of the tenant. */
  readonly webhook: string;
  /** Under which id the platform knows whoever writes from a number. */
  find(scope: TenantScope, number: string): Promise<string>;
}

/** Whether customers can speak in the chat of the site. */
export interface VoicePort extends ChannelPort {
  /** The providers the operator has that may have this tenant's data. */
  choices(): readonly string[];
}

/** The number at which customers call the assistant. */
export interface CallsPort extends ChannelPort {
  /** Where the provider asks when a call comes in, and where it tells what became of one, below the address of the tenant. */
  readonly answerPath: string;
  readonly eventPath: string;
  /** What passes through each provider there is. Which one it is, the setting says. */
  readonly passesBy: Readonly<Record<string, LocalizedText>>;
}

/** The switch of the whole deployment, kept by the server. */
export interface PlatformSwitchPort {
  current(): RuntimeMode;
  refresh(): Promise<RuntimeMode>;
  set(change: { readonly mode: RuntimeMode; readonly by: ActorRef; readonly reason: string }): Promise<void>;
}

export interface ControlPlaneDeps {
  readonly storage: StoragePort;
  readonly platform: StoreAdapter['platform'];
  readonly trust: Trust;
  readonly signer: LedgerSigner;
  readonly identity: Identity;
  readonly policy: Policy;
  /** What is remembered of past decisions. */
  readonly facts: Pick<DecisionFacts, 'read'>;
  readonly packs: readonly LoadedPack[];
  readonly registry: PackRegistry;
  readonly overlays: Overlays;
  readonly gateway: ActionGateway;
  readonly models: ModelGateway;
  /** Which models are in service and which are on their way. */
  readonly modelLife: ModelLifecycle;
  /** Runs the evaluation sets of every loaded pack with one route, away from everything of the deployment. */
  readonly examine: Examine;
  readonly knowledge: Knowledge;
  readonly runtime: AgentRuntime;
  readonly web: WebSettingsPort;
  readonly securityExport: SecurityExportPort;
  readonly whatsapp: WhatsAppPort;
  readonly voice: VoicePort;
  readonly calls: CallsPort;
  /** What tenants use, and what their plans say about it. */
  readonly metering: Metering;
  /** Whatever sends invoices. */
  readonly billing: BillingPort;
  /** For so many months after its own an invoice is kept. Without it, for good. */
  readonly invoicesKeptMonths?: number;
  /** For the operator: the usage of a tenant could not be counted, or an invoice not handed over. */
  readonly onUsageTrouble: (what: string, error: unknown) => void;
  /** How somebody tries the platform without anybody of the operator's. Without it nobody can sign up; trials that are there still end. */
  readonly signUp?: SignUp;
  /** A digest under a key of the platform's own that nobody reads outside of the store. */
  readonly keyed: (purpose: string, text: string) => Promise<string>;
  /** For the operator: a letter did not go out, or a trial did not end. No address is in it. */
  readonly onTrialTrouble: (what: string, error: unknown) => void;
  readonly mode: PlatformSwitchPort;
  /** What the platform does beside what laws and standards ask for. Data, from the directory of the deployment. */
  readonly frameworks: Frameworks;
  /** Where a draft is tried without touching anything. */
  readonly sandbox: SandboxPort;
  /** Whether a reference to a credential lies where this tenant's may lie. It looks at the reference and at nothing else. */
  readonly credentials: { mayUse(scope: TenantScope, ref: string): boolean };
  /** The scope the platform's own ledger, approvals and switch are kept in. Refuses inside a tenant's flow. */
  readonly reservedScope: (scope: PlatformScope) => TenantScope;
  /** The region this deployment runs in: a tenant whose data may not be here is not made here. */
  readonly region?: string;
  readonly clock: Clock;
  readonly crypto: CryptoRegistry;
}

export type Ledger = Pick<AuditLedgerPort, 'append' | 'appendPlatform'>;
export type { JsonObject, Tenant };

/** Who acts, as it is recorded. */
export function actorOf(principal: Principal): ActorRef {
  const behind = principal.responsible;
  return behind === undefined ? { kind: principal.kind, id: principal.id } : { kind: principal.kind, id: principal.id, onBehalfOf: { kind: behind.kind, id: behind.id } };
}

/** Every item of a list that comes a page at a time. For what is bounded by configuration, not for customers' data. */
export async function allOf<T>(page: (cursor: string | undefined) => Promise<{ readonly items: readonly T[]; readonly cursor?: string }>, most = 5000): Promise<T[]> {
  const items: T[] = [];
  let cursor: string | undefined;
  do {
    const next = await page(cursor);
    items.push(...next.items);
    cursor = next.cursor;
  } while (cursor !== undefined && items.length < most);
  return items;
}
