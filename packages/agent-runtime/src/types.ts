/** What the runtime is given, and the shapes its parts share. */
import type {
  ActionGatewayPort, AuditLedgerPort, AutonomyLevel, Citation, Clock, ConfirmationRequest, ConsentPort, CryptoRegistry, IdGenerator, JsonObject, JsonPrimitive, JsonValue,
  KnowledgePort, Locale, ModelPort, PackRegistryPort, PublicError, StoragePort, TelemetryPort, Tenant, TenantScope, TurnRequest, TurnRouteTrace, TurnStatus, TurnTrace, UiPayload,
} from '@ameen/kernel';
import type { Evidence } from './grounding/evidence.js';
import type { Journal } from './journal.js';
import type { PackView } from './pack-view.js';
import type { GiveWay, MessageTexts } from './patterns.js';
import type { Route } from './router.js';

/** `normal`: everything the ceilings allow. `safe`: fixed and approved answers only, no model and no write. `stopped`: nothing is answered. */
export type RuntimeMode = 'normal' | 'safe' | 'stopped';

export interface RuntimeLimits {
  /** How long a node holds a session's turn before another may take it up. */
  readonly leaseMs: number;
  /** How long a session's record is kept after its last turn. */
  readonly sessionMs: number;
  /** How long a question that waits for an answer stays open. */
  readonly dialogueMs: number;
  /** How often, and how long, a message waits for the turn before it in its session. */
  readonly busyRetries: number;
  readonly busyWaitMs: number;
  /** How often a turn is taken up again before it is ended as failed. */
  readonly maxResumes: number;
  /** The most actions a model may choose in one turn, and the rounds it has to choose them. */
  readonly maxToolSteps: number;
  readonly maxPlanRounds: number;
  /** The most output tokens of one planning or wording call. */
  readonly maxModelTokens: number;
  readonly modelTimeoutMs: number;
  /** The time one turn may take. Past it no further step is started. */
  readonly turnTimeoutMs: number;
  /** The most requests one message is divided into. */
  readonly maxIntents: number;
  readonly maxInputChars: number;
}

export const DEFAULT_LIMITS: RuntimeLimits = Object.freeze({
  leaseMs: 120_000, sessionMs: 24 * 3_600_000, dialogueMs: 15 * 60_000, busyRetries: 20, busyWaitMs: 100, maxResumes: 2,
  maxToolSteps: 4, maxPlanRounds: 2, maxModelTokens: 800, modelTimeoutMs: 20_000, turnTimeoutMs: 60_000, maxIntents: 4, maxInputChars: 4000,
});

export interface RuntimeOptions {
  readonly storage: Pick<StoragePort, 'kv' | 'events' | 'jobs'>;
  readonly ledger: Pick<AuditLedgerPort, 'append'>;
  readonly packs: PackRegistryPort;
  readonly actions: ActionGatewayPort;
  /** Without a model the runtime routes by rules and answers from results. */
  readonly model?: Pick<ModelPort, 'generate'>;
  readonly knowledge?: KnowledgePort;
  readonly consent?: ConsentPort;
  readonly telemetry?: TelemetryPort;
  readonly clock?: Clock;
  readonly ids?: IdGenerator;
  readonly crypto?: CryptoRegistry;
  readonly wait?: (ms: number) => Promise<void>;
  readonly giveWay?: GiveWay;
  /** The switch for every tenant of this deployment, kept current by the server. Asked before every step. */
  readonly platformMode?: () => RuntimeMode;
  /**
   * The verified full name of the customer of a turn, from the tenant's own identity. It is passed
   * to every model call as one personal value. Never free text the customer chose.
   */
  readonly customerName?: (scope: TenantScope, request: TurnRequest) => Promise<string | undefined>;
  /** `model`: a model words the answers and the wording is checked against the results. `template`: answers are built from results. */
  readonly wording?: 'model' | 'template';
  /** Purposes a customer must have consented to before an action that is not public runs for them. */
  readonly requiredConsent?: readonly string[];
  /** After a plain answer, ask the pack's suggestion action whether something may help. Policy still decides. */
  readonly suggestions?: boolean;
  /** The tenant of a scope, for a call that does not come inside the tenant's flow. */
  readonly tenant?: (scope: TenantScope) => Promise<Tenant | undefined>;
  /** Names this node in a session's record. */
  readonly nodeId?: string;
  readonly limits?: Partial<RuntimeLimits>;
}

/** A value a slot holds while a dialogue runs. */
export type SlotValue = JsonPrimitive;

/** A request that waits for a value of the customer. */
export interface Filling {
  readonly action: string;
  readonly slots: Readonly<Record<string, SlotValue>>;
  /** The slot the last question was about. */
  readonly asked?: string;
  /** The choices that were offered for it. */
  readonly options?: readonly string[];
  /** The last slot that was filled from a choice, and the choices: for "the other one". */
  readonly chosen?: { readonly slot: string; readonly options: readonly string[] };
  readonly decidedBy: TurnRouteTrace['decidedBy'];
  readonly ruleId?: string;
}

/** A write that waits for the customer's yes or no. */
export interface Pending {
  readonly token: string;
  readonly action: string;
  readonly expiresAt: string;
  /** The level the write was asked at. */
  readonly level: AutonomyLevel;
}

/** What a session carries from one turn to the next. It belongs to one tenant, one session and one customer. */
export interface Dialogue {
  readonly expiresAt: number;
  readonly filling?: Filling;
  readonly pending?: Pending;
  /** Requests of an earlier message that wait for the one before them: as the customer wrote them. */
  readonly queue: readonly string[];
  /** Values the customer gave in this dialogue. An answer may repeat them. */
  readonly given: readonly string[];
  /** Suggestion rules that were used in this session. */
  readonly offered: readonly string[];
  /** What the session was about, in the packs' words, and what was written in it. */
  readonly signals: readonly string[];
}

export const EMPTY_DIALOGUE: Dialogue = Object.freeze({ expiresAt: 0, queue: [], given: [], offered: [], signals: [] });

/** One request of a message, and what became of it. */
export interface Part {
  readonly route: Route;
  readonly outcome: TurnRouteTrace['outcome'];
  readonly status: TurnStatus;
  readonly level: AutonomyLevel;
  /** Built from the results, or a fixed text. Always safe to send. */
  readonly text: string;
  readonly ui: readonly UiPayload[];
  readonly citations: readonly Citation[];
  readonly receiptIds: readonly string[];
  /** The masked result of an executed action. */
  readonly result?: JsonValue;
  readonly confirmation?: ConfirmationRequest;
  readonly askedSlot?: string;
  readonly error?: PublicError;
  /** Whether a model may reword `text`. Never for a question, a confirmation or a refusal. */
  readonly rewordable?: boolean;
}

/** Everything one turn works with. */
export interface TurnContext {
  readonly options: RuntimeOptions;
  readonly limits: RuntimeLimits;
  readonly scope: TenantScope;
  readonly tenant: Tenant;
  readonly request: TurnRequest;
  readonly turnId: string;
  readonly locale: Locale;
  readonly journal: Journal;
  readonly view: PackView;
  /** The lowest of the tenant's and its packs' ceilings; `L0` in safe mode. */
  readonly ceiling: AutonomyLevel;
  readonly mode: RuntimeMode;
  readonly startedAt: number;
  /** The verified name of the customer, when it is long enough to pass on. */
  readonly customerName?: string;
  /** Refuses with `unavailable` when the tenant or the platform was stopped since the turn began. */
  live(): Promise<void>;
  now(): number;
  /** The dialogue as the turn leaves it. */
  dialogue: Dialogue;
  /** What an answer of this turn may state. */
  readonly evidence: Evidence;
  /** Counted for the trace. */
  modelCalls: number;
  texts?: MessageTexts;
  guard?: string;
  grounding: TurnTrace['grounding'];
  strategy: TurnTrace['strategy'];
  /** The highest level a request of this turn was made at. */
  level: AutonomyLevel;
  /** A result of this turn holds text that reads as instructions: no model is given the results. */
  tainted: boolean;
  /** Confirmation tokens of this turn. They are never part of a text. */
  readonly tokens: string[];
  /** The instructions models were given in this turn. */
  readonly systemTexts: string[];
  /** Writes to the tenant's ledger, once however often the turn is taken up. Rejects when the ledger does. */
  audit(type: string, subject: string, data: JsonObject): Promise<void>;
}

