/** What the runtime is given, and the shapes its parts share. */
import type {
  ActionGatewayPort, AuditLedgerPort, AutonomyLevel, Citation, Clock, ConfirmationRequest, ConsentPort, CryptoRegistry, ErasurePort, IdGenerator, IdentityPort, JsonObject, JsonPrimitive, JsonValue,
  KnowledgePort, Locale, ModelPort, ModelSession, OutboundPort, PackRegistryPort, ProposalGatePort, PublicError, StoragePort, TelemetryPort, Tenant, TenantScope, TurnRequest, TurnRouteTrace, TurnStatus, TurnTrace, UiPayload,
} from '@ameen/kernel';
import type { Passing } from './allowance.js';
import type { CaseWhy } from './cases/types.js';
import type { CaseOfTurn } from './cases/turn.js';
import type { Evidence } from './grounding/evidence.js';
import type { FixedTexts } from './grounding/fixed.js';
import type { Journal } from './journal.js';
import type { PackView } from './pack-view.js';
import type { GiveWay, MessageTexts } from './patterns.js';
import type { Findings } from './intake.js';
import type { Route } from './router.js';
import type { RunsOfTurn } from './runs/news.js';
import type { When } from './when.js';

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
  /**
   * For how long after a turn began the action gateway is trusted to still hold the record of its
   * requests. Within it, no record means the request never arrived. It must not be longer than the
   * gateway keeps its records.
   */
  readonly lookupMs: number;
}

export const DEFAULT_LIMITS: RuntimeLimits = Object.freeze({
  leaseMs: 120_000, sessionMs: 24 * 3_600_000, dialogueMs: 15 * 60_000, busyRetries: 20, busyWaitMs: 100, maxResumes: 2,
  maxToolSteps: 4, maxPlanRounds: 2, maxModelTokens: 800, modelTimeoutMs: 20_000, turnTimeoutMs: 60_000, maxIntents: 4, maxInputChars: 4000, lookupMs: 24 * 3_600_000,
});

export interface RuntimeOptions {
  readonly storage: Pick<StoragePort, 'kv' | 'events' | 'jobs' | 'documents'> & Partial<Pick<StoragePort, 'holdings'>>;
  readonly ledger: Pick<AuditLedgerPort, 'append'>;
  readonly packs: PackRegistryPort;
  readonly actions: ActionGatewayPort;
  /** Without a model the runtime routes by rules and answers from results. */
  readonly model?: Pick<ModelPort, 'generate'>;
  readonly knowledge?: KnowledgePort;
  readonly consent?: ConsentPort;
  readonly telemetry?: TelemetryPort;
  /** Keeps a turn that runs from keeping anything about a person who was erased meanwhile. The server always gives it. */
  readonly erasures?: ErasurePort;
  /** Asked whether a member of staff may decide on an approval of a workflow. Without it nobody may. */
  readonly identity?: Pick<IdentityPort, 'authorize'>;
  readonly clock?: Clock;
  readonly ids?: IdGenerator;
  readonly crypto?: CryptoRegistry;
  readonly wait?: (ms: number) => Promise<void>;
  readonly giveWay?: GiveWay;
  /**
   * The switch for every tenant of this deployment, kept current by the server. Asked before every
   * step. It has to be given: a runtime that was built without one refuses to be built, so that a
   * deployment cannot run without its kill switch by leaving a line out.
   */
  readonly platformMode: () => RuntimeMode;
  /** The tenant's time zone, as an IANA name. Wall-clock times a customer gives are times in it. Without one, only a moment that states its own offset is taken. */
  readonly timeZone?: (tenant: Tenant) => string | undefined;
  /**
   * The verified full name of the customer of a turn, from the tenant's own identity. It is passed
   * to every model call as one personal value. Never free text the customer chose.
   */
  readonly customerName?: (scope: TenantScope, request: TurnRequest) => Promise<string | undefined>;
  /** `model`: a model words the answers and the wording is checked against the results. `template`: answers are built from results. */
  readonly wording?: 'model' | 'template';
  /** For which models a change may be proposed by the model itself. Without it no model proposes one. */
  readonly proposals?: ProposalGatePort;
  /** Purposes a customer must have consented to before an action that is not public runs for them. */
  readonly requiredConsent?: readonly string[];
  /** Told of every turn that ended the ordinary way, once, after its answer is kept. Nobody waits for it, and what it throws is dropped. For watching a new model. */
  readonly onTurn?: (tenant: Tenant, turn: { readonly session?: ModelSession; readonly trace: TurnTrace }) => void;
  /**
   * Asked once before a new request is begun, and never for an answer to something that is open:
   * what the tenant agreed on may be used up. Without it nothing is. What it throws lets the turn go on.
   */
  readonly allowance?: (scope: TenantScope, asked: { readonly channel: string; readonly newConversation: boolean }) => Promise<{ readonly measure: string } | undefined>;
  /** After a plain answer, ask the pack's suggestion action whether something may help. Policy still decides. */
  readonly suggestions?: boolean;
  /** For channels that can reach a customer who has not asked. Without it, what people write waits until it is fetched. */
  readonly outbound?: OutboundPort;
  /** The tenant of a scope, for a call that does not come inside the tenant's flow. */
  readonly tenant?: (scope: TenantScope) => Promise<Tenant | undefined>;
  /** Names this node in a session's record. */
  readonly nodeId?: string;
  readonly limits?: Partial<RuntimeLimits>;
}

/** A value a slot holds while a dialogue runs. */
export type SlotValue = JsonPrimitive;

/**
 * Who chose an action. It goes along with a request from the choice to the last yes, through every
 * form in which it is kept, and is required in each: a change that lost it is not sent. A model's
 * choice of a change needs a pass, which has to hold until it is sent.
 */
export type Chooser = { readonly by: 'rules' } | { readonly by: 'customer' } | { readonly by: 'model'; readonly pass?: string };
export const BY_RULES: Chooser = Object.freeze({ by: 'rules' });
/** A model only named the change, and the customer, asked whether that is what they want, said yes. From there on it is their choice, and every value of it is theirs. */
export const BY_CUSTOMER: Chooser = Object.freeze({ by: 'customer' });
/** A model named or chose this, and has no pass for a change: as it stands, no change can be sent. */
export const BY_MODEL: Chooser = Object.freeze({ by: 'model' });

/** A request that waits for a value of the customer. */
export interface Filling {
  readonly action: string;
  readonly slots: Readonly<Record<string, SlotValue>>;
  /** The slot the last question was about. */
  readonly asked?: string;
  /** The choices that were offered for it. */
  readonly options?: readonly string[];
  /** The slot that was filled last: what a correction without a name is about. */
  readonly last?: string;
  /** The last slot that was filled from a choice, and the choices: for "the other one". */
  readonly chosen?: { readonly slot: string; readonly options: readonly string[] };
  readonly decidedBy: TurnRouteTrace['decidedBy'];
  readonly ruleId?: string;
  readonly chosenBy: Chooser;
}

/** A write that waits for the customer's yes or no. */
export interface Pending {
  readonly token: string;
  /** The idempotency key of the request the gateway asked about: under it the gateway keeps what became of it. */
  readonly key?: string;
  readonly action: string;
  readonly expiresAt: string;
  /** The level the write was asked at. */
  readonly level: AutonomyLevel;
  readonly chosenBy: Chooser;
}

/**
 * A write the runtime understood from what the customer wrote, shown to the customer and not yet
 * sent anywhere. Only a yes in a later message sends it.
 */
export interface Proposal {
  readonly action: string;
  readonly args: JsonObject;
  readonly level: AutonomyLevel;
  readonly decidedBy: TurnRouteTrace['decidedBy'];
  readonly ruleId?: string;
  readonly chosenBy: Chooser;
  /** The customer's message, when only the action was shown and its values are still to be found in it or asked for. */
  readonly text?: string;
}

/**
 * The one question a session has open: for a value, or for a yes or a no. It is what an answer is
 * an answer to. It names the reply that showed it, what it asked, and who may answer it.
 */
export interface OpenQuestion {
  /** Not to be guessed, and used once. A press answers the question only when it carries this. */
  readonly id: string;
  /** `step`: what a run of a workflow asks. `slot`: a value is asked for. `proposal`: a write the runtime showed. `confirmation`: a confirmation of the action gateway. */
  readonly kind: 'slot' | 'proposal' | 'confirmation' | 'step';
  /** The turn whose reply showed it, or said that it still waits. It can be answered only while that turn is the last of the session that ended the ordinary way. */
  readonly turnId: string;
  /** When that reply was ready, by the injected clock: a message that was received before it is no answer to it. */
  readonly shownAt: number;
  readonly action: string;
  /** The digest of the action and of the values as they were shown. */
  readonly digest: string;
  /** The customer it was put to. Only they, in person, can say yes to it. */
  readonly customerId?: string;
  /** Its words, with the values it asks about: for somebody who hears it and has to hear it again. */
  readonly text?: string;
  /** How often something was heard that sounded like an answer to it and was none. */
  readonly unclear?: number;
}

/** What a run of a workflow asked. The run is kept elsewhere and knows nothing of this session; the token of the gateway is here and in no run. */
export interface RunAsking {
  readonly run: string;
  readonly step: string;
  readonly action: string;
  /** `value`: for a value. `assent`: a yes to the action with its values. `confirm`: the gateway's own question. */
  readonly what: 'value' | 'assent' | 'confirm';
  readonly filling?: Filling;
  readonly args?: JsonObject;
  readonly digest?: string;
  readonly token?: string;
  readonly key?: string;
}

/** What a session carries from one turn to the next. It belongs to one tenant, one session and one customer. */
export interface Dialogue {
  readonly expiresAt: number;
  /** The question that is open. `filling`, `pending`, `proposal` or `asking` holds what it is about; never more than one of them. */
  readonly question?: OpenQuestion;
  readonly filling?: Filling;
  readonly pending?: Pending;
  readonly proposal?: Proposal;
  readonly asking?: RunAsking;
  /** Requests of an earlier message that wait for the one before them: as the customer wrote them. */
  readonly queue: readonly string[];
  /** Suggestion rules that were used in this session. */
  readonly offered: readonly string[];
  /** What the session was about, in the packs' words, and what was written in it. */
  readonly signals: readonly string[];
}

export const EMPTY_DIALOGUE: Dialogue = Object.freeze({ expiresAt: 0, queue: [], offered: [], signals: [] });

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
  /** The gateway carried something out, or may have: the customer is told of it whatever else happens to the turn. */
  readonly acted?: boolean;
  /** A person has to go on with it: what of it goes into the case. */
  readonly passOn?: { readonly why: CaseWhy; readonly queue?: string; readonly action?: string; readonly receipt?: string };
  /** Held back by the mode, a ceiling, consent or assent, before anything was sent: a question it answered stays open. */
  readonly held?: boolean;
}

/** On whose behalf something is asked of the gateway, and under which limits: a turn, or a step of a workflow with nobody there. */
export interface Caller extends Pick<TurnContext, 'options' | 'limits' | 'scope' | 'tenant' | 'turnId' | 'view' | 'ceiling' | 'mode' | 'attemptAt' | 'noModel' | 'erasureStamp' | 'modeNow' | 'now'> {
  readonly request: Pick<TurnRequest, 'customer' | 'actor' | 'principal' | 'channel' | 'sessionId'>;
  /** A step of a workflow that goes on by itself. Nobody can say yes to anything now. */
  readonly nobodyThere?: true;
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
  /** The conversation, for the calls to a model. Not known of a session that began before it was kept. */
  readonly session?: ModelSession;
  /** The verified name of the customer, when it is long enough to pass on. */
  readonly customerName?: string;
  /** The mode in force at this moment. A switch that cannot be read counts as `stopped`. */
  modeNow(): Promise<RuntimeMode>;
  /** When this try of the turn began: the time a turn may take is counted from here. */
  readonly attemptAt: number;
  /** The clock and the tenant's zone, for dates and times a customer gives. */
  readonly when: When;
  /** From the moment the turn began: goes along with every request to the gateway. */
  readonly erasureStamp?: string;
  /** What the way in found in the message. */
  readonly findings: Findings;
  /** No model is called in this turn: the customer's name could not be had. */
  readonly noModel: boolean;
  /** The turn is part of a conversation that was counted already. */
  readonly conversing: boolean;
  /** It was asked, once, whether the tenant may take a new request: it may, or only this goes to people. */
  gate?: 'open' | Passing;
  /** Every part that came from an answer of the gateway, as it was made: what the turn did, whatever becomes of the turn. */
  readonly told: Part[];
  now(): number;
  /** The dialogue as the turn leaves it. */
  dialogue: Dialogue;
  /** What an answer of this turn may state: the results of its actions and the passages it cites. Nothing else. */
  readonly evidence: Evidence;
  /** Fixed texts of the engine and the packs, and the lines the runtime built itself: an answer may hold them whole, as they stand. */
  readonly fixed: FixedTexts;
  /** The last turn of the session that had ended the ordinary way when this message arrived. */
  readonly sawLast?: string;
  /** Counted for the trace. */
  modelCalls: number;
  texts?: MessageTexts;
  guard?: string;
  /** What was spoken could not be taken for anything. */
  unclear?: true;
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
  /** The runs of the customer's workflows. Not there for somebody the platform does not know. */
  readonly runs?: RunsOfTurn;
  /** The way to people, for a tenant that named queues or did so once. */
  readonly cases?: CaseOfTurn;
  /** What records call the session. Its id is a secret, and in none of them. */
  readonly sessionName: string;
}

