/** The engine with small stand-ins for everything it reaches through a port: a store, a ledger, packs, the action gateway and a model. */
import {
  ErrorCodes, PlatformError, createManualClock, tenantScope, tryCurrentTenantContext,
  type ActionDef, type ActionGatewayPort, type ActionLookup, type ActionOutcome, type ActionRequest, type ActionWithdrawal, type AuditEntry, type ConfirmationSubmission, type JsonObject, type JsonValue, type KvEntry, type ModelRequest, type ModelResponse,
  type PackRegistryPort, type SlotDef, type StoragePort, type StoredEvent, type Tenant, type TenantId, type TurnInput, type TurnRequest, type TurnResponse, type TurnTrace,
} from '@ameen/kernel';
import { createAgentRuntime, type AgentRuntime, type RuntimeOptions } from '../src/index.js';

export const START = Date.parse('2026-12-24T08:00:00.000Z');
const at = new Date(START).toISOString();
export const tenantOf = (id: string, changes: Partial<Tenant> = {}): Tenant => ({ id: id as TenantId, displayName: id, mode: 'demo', status: 'active', residency: { restrict: false, home: 'local', allowed: [] }, autonomyCeiling: 'L3', defaultLocale: 'en', locales: ['en', 'ar'], packIds: ['shop'], privacy: { anonymiseModelInput: true }, createdAt: at, updatedAt: at, ...changes });

type Storage = Pick<StoragePort, 'kv' | 'events' | 'jobs' | 'documents'>;

/** How the store fails at the write `failAt`: from then on, at that write only, by never answering it (the node that waits for it is gone), or by reporting an error for a write that took effect. */
export type FailHow = 'down' | 'once' | 'hang' | 'after';
/** A job of the queue of cases, as it waits. */
export interface CaseJob { readonly payload: JsonObject; readonly at: number; readonly key?: string }
type Failing = { readonly caseJobs: CaseJob[]; /** Counts the writes by which a turn is found again by its person, and the place of its answer, too. Otherwise a test names a write by its place among those of the turn itself. */ countNotes: boolean; readonly jobsQueued: JsonObject[]; /** Jobs of the queue of runs, with their times. */ readonly looks: { runId: string; at: number }[]; writes: number; failAt: number | undefined; failHow: FailHow; hung: number; dump(): string; written(): string };

/** A store in memory, with the conditions of the real one: versions, expiry, expected sequences. Tenants share nothing. */
export function memoryStorage(now: () => number): Storage & Failing {
  const kv = new Map<string, { value: JsonValue; version: number; expires?: number }>();
  const streams = new Map<string, StoredEvent[]>();
  const documents = new Map<string, { id: string; value: JsonObject; version: number }>();
  const everWritten: string[] = [];
  /** The last place that was ever given in a stream: trimming never lowers it. */
  const ends = new Map<string, number>();
  const conflict = (): never => { throw new PlatformError(ErrorCodes.CONFLICT); };
  const self = {
    /** Everything the store holds, of every tenant: every value and every event, as text. */
    dump: (): string => JSON.stringify([[...kv], [...streams], ...(documents.size > 0 ? [[...documents]] : [])]),
    /** Everything that was ever given to the store to keep, also what was replaced, deleted or trimmed since: every value and every event, as text. */
    written: (): string => everWritten.join('\n'),
    countNotes: false, jobsQueued: [] as JsonObject[], looks: [] as { runId: string; at: number }[], caseJobs: [] as CaseJob[], writes: 0, failAt: undefined as number | undefined, failHow: 'down' as FailHow, hung: 0,
    kv: {
      async get(scope: { tenantId: string }, namespace: string, key: string) {
        const entry = kv.get(`${scope.tenantId}/${namespace}/${key}`);
        return entry && (entry.expires === undefined || entry.expires > now()) ? ({ key, value: structuredClone(entry.value), version: entry.version } as KvEntry<never>) : undefined;
      },
      async set(scope: { tenantId: string }, namespace: string, key: string, value: JsonValue, options: { ifVersion?: number; ttlMs?: number } = {}) {
        everWritten.push(JSON.stringify([namespace, key, value]));
        if (self.countNotes || !(namespace.startsWith('runtime.person_') || (namespace === 'runtime.results' && Object.keys(value as object).length === 0))) await write();
        const name = `${scope.tenantId}/${namespace}/${key}`;
        const found = kv.get(name);
        const current = found && (found.expires === undefined || found.expires > now()) ? found.version : 0;
        if (options.ifVersion !== undefined && options.ifVersion !== current) conflict();
        kv.set(name, { value: structuredClone(value), version: current + 1, ...(options.ttlMs === undefined ? {} : { expires: now() + options.ttlMs }) });
        late();
        return current + 1;
      },
      async delete(scope: { tenantId: string }, namespace: string, key: string, options: { ifVersion?: number } = {}) {
        await write();
        const name = `${scope.tenantId}/${namespace}/${key}`;
        const found = kv.get(name);
        const current = found && (found.expires === undefined || found.expires > now()) ? found.version : 0;
        if (options.ifVersion !== undefined && options.ifVersion !== current) conflict();
        late();
        return kv.delete(name) && current > 0;
      },
      async list(scope: { tenantId: string }, namespace: string, { prefix = '' }: { prefix?: string } = {}) {
        const start = `${scope.tenantId}/${namespace}/`;
        return { items: [...kv].filter(([name, entry]) => name.startsWith(start + prefix) && (entry.expires === undefined || entry.expires > now())).map(([name, entry]) => ({ key: name.slice(start.length), value: structuredClone(entry.value), version: entry.version })) };
      },
    },
    events: {
      async append(scope: { tenantId: string }, stream: string, events: readonly { type: string; data: JsonObject }[], options: { expectedSequence?: number } = {}) {
        everWritten.push(JSON.stringify([stream, events]));
        await write();
        const name = `${scope.tenantId}/${stream}`;
        const list = streams.get(name) ?? [];
        const last = ends.get(name) ?? 0;
        if (options.expectedSequence !== undefined && options.expectedSequence !== last) conflict();
        events.forEach((event, index) => list.push({ ...structuredClone(event), stream, sequence: last + index + 1, recordedAt: new Date(now()).toISOString() }));
        streams.set(name, list);
        ends.set(name, last + events.length);
        late();
        return last + events.length;
      },
      async read(scope: { tenantId: string }, stream: string, { afterSequence = 0, limit }: { afterSequence?: number; limit?: number } = {}) {
        return structuredClone((streams.get(`${scope.tenantId}/${stream}`) ?? []).filter(({ sequence }) => sequence > afterSequence).slice(0, limit));
      },
      async bounds(scope: { tenantId: string }, stream: string) {
        const list = streams.get(`${scope.tenantId}/${stream}`) ?? [];
        const last = ends.get(`${scope.tenantId}/${stream}`) ?? 0;
        return { last, firstRetained: list[0]?.sequence ?? last + 1 };
      },
      async trim(scope: { tenantId: string }, stream: string, before: number) {
        const name = `${scope.tenantId}/${stream}`;
        streams.set(name, (streams.get(name) ?? []).filter((event) => event.sequence >= before));
        return 0;
      },
    },
    documents: {
      async get(scope: { tenantId: string }, collection: string, id: string) {
        return structuredClone(documents.get(`${scope.tenantId}/${collection}/${id}`));
      },
      async put(scope: { tenantId: string }, collection: string, id: string, value: JsonObject, options: { ifVersion?: number } = {}) {
        everWritten.push(JSON.stringify([collection, id, value]));
        await write();
        const name = `${scope.tenantId}/${collection}/${id}`;
        const current = documents.get(name)?.version ?? 0;
        if (options.ifVersion !== undefined && options.ifVersion !== current) conflict();
        const row = { id, value: structuredClone(value), version: current + 1 };
        documents.set(name, row);
        late();
        return structuredClone(row);
      },
      async delete(scope: { tenantId: string }, collection: string, id: string, options: { ifVersion?: number } = {}) {
        await write();
        const name = `${scope.tenantId}/${collection}/${id}`;
        const current = documents.get(name)?.version ?? 0;
        if (options.ifVersion !== undefined && options.ifVersion !== current) conflict();
        late();
        return documents.delete(name);
      },
      async query(scope: { tenantId: string }, collection: string, { where = {}, orderBy, limit = 100, cursor = '0' }: { where?: JsonObject; orderBy?: { field: string; direction: string }; limit?: number; cursor?: string } = {}) {
        const rows = [...documents].filter(([name, { value }]) => name.startsWith(`${scope.tenantId}/${collection}/`) && Object.entries(where).every(([field, wanted]) => value[field] === wanted)).map(([, row]) => structuredClone(row));
        if (orderBy) rows.sort((a, b) => (String(a.value[orderBy.field]) < String(b.value[orderBy.field]) ? -1 : 1) * (orderBy.direction === 'asc' ? 1 : -1));
        const end = Number(cursor) + limit;
        return { items: rows.slice(Number(cursor), end), ...(end < rows.length ? { cursor: String(end) } : {}) };
      },
    },
    jobs: {
      async enqueue(_scope: unknown, job: { queue: string; payload: JsonObject; runAt?: string; dedupeKey?: string }) {
        await write();
        if (job.queue === 'runtime.cases') {
          // One with the same key is not added while the first waits, as in the real store.
          if (job.dedupeKey === undefined || !self.caseJobs.some(({ key }) => key === job.dedupeKey)) self.caseJobs.push({ payload: job.payload, at: Date.parse(job.runAt ?? ''), ...(job.dedupeKey === undefined ? {} : { key: job.dedupeKey }) });
          return 'job';
        }
        if (job.queue === 'runtime.runs') return void self.looks.push({ runId: String(job.payload['runId']), at: Date.parse(job.runAt ?? '') });
        self.jobsQueued.push(job.payload);
        return `job-${self.jobsQueued.length}`;
      },
    },
  };
  let lost = false;
  /** The write took effect, and the answer was lost on its way back. */
  function late(): void {
    if (!lost) return;
    lost = false;
    throw new Error('the store answered with an error after the write');
  }
  async function write(): Promise<void> {
    self.writes += 1;
    if (self.failAt === undefined || self.writes < self.failAt) return;
    if (self.failHow !== 'down') self.failAt = undefined;
    if (self.failHow === 'after') return void (lost = true);
    if (self.failHow !== 'hang') throw new Error('the store stopped');
    self.hung += 1;
    await new Promise<never>(() => undefined);
  }
  return self as unknown as Storage & Failing;
}

const slot = (name: string, changes: Partial<SlotDef> = {}): SlotDef => ({ name, type: 'string', required: true, description: `The ${name}.`, prompt: { en: `Which ${name}?` }, ...changes });
const ME = slot('customerId', { bind: 'customer.id' });
const action = (id: string, title: string, changes: Partial<ActionDef> = {}): ActionDef => ({ id, version: '1', title: { en: title }, description: `${title}.`, access: 'read', riskTier: 'low', minStrategyLevel: 'L1', maxAutonomy: 'L3', slots: [ME], confirmation: 'never', resultMasking: [], dataClassification: 'personal', idempotent: true, ...changes });

export const ACTIONS: readonly ActionDef[] = [
  action('orders.status', 'Order status', { slots: [ME, slot('order')] }),
  action('orders.list', 'Orders'),
  action('orders.search', 'Search orders', { slots: [ME, slot('text', { required: false })] }),
  action('orders.cancel', 'Cancel an order', { access: 'write', riskTier: 'high', minStrategyLevel: 'L3', confirmation: 'always', idempotent: false, slots: [ME, slot('order'), slot('reason', { type: 'enum', values: ['late', 'mistake'], required: false })] }),
  action('orders.note', 'Add a note', { access: 'write', minStrategyLevel: 'L3', idempotent: false, slots: [ME, slot('note')] }),
  action('info.hours', 'Opening hours', { minStrategyLevel: 'L0', dataClassification: 'public', slots: [] }),
  action('info.returns', 'Returns', { minStrategyLevel: 'L0', dataClassification: 'public', slots: [] }),
  action('vault.erase', 'Erase everything', { access: 'write', minStrategyLevel: 'L3', idempotent: false, slots: [ME] }),
  // In no agent of the stand-in pack: a test that wants it puts it into one.
  action('orders.gift', 'Gift wrapping', { access: 'write', minStrategyLevel: 'L3', idempotent: false, slots: [ME, slot('order'), slot('wrap', { type: 'boolean' }), slot('when', { type: 'datetime', required: false })] }),
  // The same: a change that may be asked for at a low level.
  action('orders.pause', 'Pause an order', { access: 'write', idempotent: false, slots: [ME, slot('order')] }),
  action('help.suggest', 'Something that may help', { slots: [ME, slot('signals'), slot('offered', { required: false })] }),
];

const hint = (...patterns: string[]) => ({ patterns, weight: 2 });
export const SECTIONS: Readonly<Record<string, JsonValue>> = {
  agents: [
    { id: 'orders', displayName: { en: 'Orders' }, description: 'Orders: where they are, changing and cancelling them.', ceiling: 'L3', routing: hint('order', 'parcel', 'delivery'), subAgents: [
      { id: 'tracking', displayName: { en: 'Tracking' }, routing: hint('where', 'status', 'track', 'list'), actions: ['orders.status', 'orders.list', 'orders.search'] },
      { id: 'changes', displayName: { en: 'Changes' }, routing: hint('cancel', 'note'), actions: ['orders.cancel', 'orders.note'] },
    ] },
    { id: 'info', displayName: { en: 'Information' }, description: 'Opening hours and how returns work.', ceiling: 'L1', routing: hint('open', 'hours', 'returns?'), subAgents: [{ id: 'about', displayName: { en: 'About' }, routing: hint('open', 'hours', 'returns?'), actions: ['info.hours', 'info.returns', 'help.suggest'] }] },
    { id: 'vault', displayName: { en: 'Vault' }, description: 'Erasing.', ceiling: 'L1', routing: hint('erase'), subAgents: [{ id: 'eraser', displayName: { en: 'Eraser' }, routing: hint('erase'), actions: ['vault.erase'] }] },
    { id: 'complaints', signal: 'complaint', displayName: { en: 'Complaints' }, description: 'Complaints.', ceiling: 'L3', routing: hint('complain', 'complaint'), subAgents: [{ id: 'cases', displayName: { en: 'Cases' }, routing: hint('complain'), actions: ['orders.list'] }] },
  ],
  routing: [{ id: 'cancel', all: ['\\bcancel\\b.{0,20}\\border'], none: ['how'], agent: 'orders', subAgent: 'changes', action: 'orders.cancel' }],
  tools: [
    { actionId: 'orders.status', routing: hint('where is', 'status'), ui: { component: 'order_card', version: 1 }, plainFields: ['name'], slotHints: { order: { patterns: [{ pattern: '\\b([a-z]{2}-\\d{3,6})\\b' }], options: { action: 'orders.list', path: '/orders/*/id' } } } },
    { actionId: 'orders.list', routing: hint('list', 'all my orders'), personalFields: ['receiver'] },
    { actionId: 'orders.cancel', routing: hint('cancel'), slotHints: { order: { patterns: [{ pattern: '\\b([a-z]{2}-\\d{3,6})\\b' }], options: { action: 'orders.list', path: '/orders/*/id' } } } },
    { actionId: 'orders.note', routing: hint('note'), slotHints: { note: { patterns: [{ pattern: 'note: (.+)$' }] } } },
    { actionId: 'info.hours', routing: hint('open', 'hours') },
    { actionId: 'info.returns', routing: hint('returns?') },
    { actionId: 'vault.erase', routing: hint('erase') },
  ],
  workflows: [], rulebook: [{ id: 'a', text: { en: 'Orders are cancelled only after the customer confirmed.' } }], autonomy: { ceiling: 'L3' }, retention: { rules: { memory: 30 } },
  disclosures: [{ version: '1.en', locale: 'en', text: 'You are chatting with an automated assistant.', show: 'conversation_start' }],
};

export const RESULTS: Readonly<Record<string, JsonValue>> = {
  'orders.status': { id: 'ab-1001', state: 'shipped', total: 250.5, currency: 'AED', expected: '2026-12-28', courier: 'Demo Post', cardNumber: '****4321' },
  'orders.list': { orders: [{ id: 'ab-1001', state: 'shipped' }, { id: 'ab-1002', state: 'packed' }] },
  'orders.search': { orders: [] },
  'orders.cancel': { status: 'cancelled', reference: 'C-77' },
  'orders.note': { status: 'saved' },
  'info.hours': { open: '09:00', close: '18:00' },
  'info.returns': { days: 14 },
  'help.suggest': { status: 'suggestion', rule: 'r1', name: 'Demo Plus' },
};

export interface Harness {
  readonly runtime: AgentRuntime;
  readonly clock: ReturnType<typeof createManualClock>;
  readonly storage: ReturnType<typeof memoryStorage>;
  readonly ledger: AuditEntry[];
  readonly requests: ActionRequest[];
  readonly confirmations: ConfirmationSubmission[];
  readonly modelCalls: ModelRequest[];
  /** The tenant in whose context each call to the gateway and to the model was made. */
  readonly contexts: (string | undefined)[];
  /** The keys the gateway was asked about. */
  readonly lookups: string[];
  /** How often each action reached the system behind the gateway. */
  readonly executed: Map<string, number>;
  readonly tenant: Tenant;
  node(changes?: Partial<RuntimeOptions>): AgentRuntime;
  tell(say: string | TurnInput, changes?: Partial<TurnRequest>, runtime?: AgentRuntime): Promise<{ response: TurnResponse; trace: TurnTrace | undefined }>;
}

export interface HarnessOptions {
  readonly tenant?: Partial<Tenant>;
  readonly runtime?: Partial<RuntimeOptions>;
  readonly sections?: Readonly<Record<string, JsonValue>>;
  readonly results?: Readonly<Record<string, JsonValue>>;
  /** What the model answers. Without it the engine has no model. */
  readonly model?: (request: ModelRequest, calls: number) => Partial<ModelResponse>;
  /** Changes what the gateway answers to a request. */
  readonly outcome?: (request: ActionRequest, executed: () => ActionOutcome) => ActionOutcome | Promise<ActionOutcome>;
  /** Changes what the gateway answers when a key comes a second time. Without it: the first outcome. */
  readonly replay?: (request: ActionRequest, first: ActionOutcome) => ActionOutcome;
  /** Changes what the gateway says became of a key. */
  readonly lookup?: (key: string) => ActionLookup;
  /** Changes what the gateway says when a key is to be closed. */
  readonly withdraw?: (key: string) => ActionWithdrawal;
  /** Actions the gateway's policy asks the customer about, though the action itself does not say so. */
  readonly asks?: readonly string[];
}

export function harness(options: HarnessOptions = {}): Harness {
  const clock = createManualClock(START);
  const storage = memoryStorage(() => clock.now());
  const tenant = tenantOf('demo-shop', options.tenant);
  const sections = { ...SECTIONS, ...options.sections };
  const results = { ...RESULTS, ...options.results };
  const [ledger, requests, confirmations, modelCalls]: [AuditEntry[], ActionRequest[], ConfirmationSubmission[], ModelRequest[]] = [[], [], [], []];
  const executed = new Map<string, number>();
  const contexts: (string | undefined)[] = [];
  const lookups: string[] = [];
  const seen = (): void => void contexts.push(tryCurrentTenantContext()?.tenant.id);
  const byKey = new Map<string, ActionOutcome>();
  const pending = new Map<string, ActionRequest>();
  const run = (request: ActionRequest): ActionOutcome => {
    executed.set(request.actionId, (executed.get(request.actionId) ?? 0) + 1);
    return { status: 'executed', receiptId: `rcpt-${requests.length}-${confirmations.length}`, result: results[request.actionId] ?? {} };
  };
  const packs = {
    packs: async () => [], actions: async () => ACTIONS, action: async (_scope: unknown, id: string) => ACTIONS.find((one) => one.id === id), defaultBinding: async () => undefined,
    section: async (_scope: unknown, name: string) => (sections[name] === undefined ? undefined : { name, version: '1', content: sections[name] }),
  } as unknown as PackRegistryPort;
  const actions: ActionGatewayPort = {
    async request(_scope, request) {
      requests.push(request);
      seen();
      const known = byKey.get(request.idempotencyKey);
      if (known) return options.replay ? options.replay(request, known) : known;
      const definition = ACTIONS.find((one) => one.id === request.actionId) as ActionDef;
      const token = `cfm_${'t'.repeat(20)}${pending.size + 1}`;
      const ask = (): ActionOutcome => (pending.set(token, request), { status: 'confirmation_required', receiptId: `rcpt-ask-${pending.size}`, confirmation: { token, actionId: request.actionId, expiresAt: new Date(clock.now() + 600_000).toISOString(), summary: { component: 'confirmation', version: 1, props: { arguments: request.args }, fallbackText: definition.title['en'] ?? '' } } });
      const first = (): ActionOutcome => (definition.confirmation === 'always' || options.asks?.includes(definition.id) ? ask() : run(request));
      const outcome = await (options.outcome ? options.outcome(request, first) : first());
      byKey.set(request.idempotencyKey, outcome);
      return outcome;
    },
    async confirm(_scope, submission) {
      confirmations.push(submission);
      seen();
      const request = pending.get(submission.token);
      pending.delete(submission.token);
      if (!request) return { status: 'failed', receiptId: 'rcpt-none', error: { code: 'confirmation_invalid', message: 'The confirmation is not valid or has expired. Start the action again.', retryable: false } };
      const outcome: ActionOutcome = submission.accepted ? run(request) : { status: 'declined', receiptId: 'rcpt-no' };
      byKey.set(request.idempotencyKey, outcome);
      return outcome;
    },
    async lookup(_scope, query) {
      lookups.push(query.idempotencyKey);
      if (options.lookup) return options.lookup(query.idempotencyKey);
      const outcome = byKey.get(query.idempotencyKey);
      if (!outcome) return { state: 'none' };
      return outcome.status === 'confirmation_required' && [...pending.values()].some((request) => request.idempotencyKey === query.idempotencyKey) ? { state: 'awaiting_confirmation' } : { state: 'settled', outcome };
    },
    async withdraw(_scope, { idempotencyKey }) {
      if (options.withdraw) return options.withdraw(idempotencyKey);
      const outcome = byKey.get(idempotencyKey);
      const waiting = [...pending].find(([, request]) => request.idempotencyKey === idempotencyKey);
      if (outcome && !waiting) return { state: 'settled', outcome };
      if (waiting) pending.delete(waiting[0]);
      byKey.set(idempotencyKey, { status: 'failed', receiptId: `rcpt-closed-${idempotencyKey}`, error: { code: 'conflict', message: 'The item changed or already exists. Reload and try again.', retryable: false } });
      return { state: 'withdrawn', receiptId: `rcpt-closed-${idempotencyKey}` };
    },
  };
  const model = options.model && {
    async generate(_scope: unknown, request: ModelRequest): Promise<ModelResponse> {
      modelCalls.push(request);
      seen();
      return { content: '', toolCalls: [], finishReason: 'stop', usage: { inputTokens: 1, outputTokens: 1 }, route: { providerRef: 'fake', modelRef: 'fake', fallbackDepth: 0, cached: false }, ...options.model?.(request, modelCalls.length) };
    },
  };
  const node = (changes: Partial<RuntimeOptions> = {}): AgentRuntime => createAgentRuntime({
    storage, packs, actions, clock, ledger: { append: async (_scope, entry) => (nameless(entry), ledger.push(entry), { sequence: ledger.length, hash: { alg: 'sha-256', value: new Uint8Array(32) } as never }) },
    wait: async (ms) => clock.advance(ms), tenant: async () => tenant, platformMode: () => 'normal', timeZone: () => 'Asia/Dubai', ...(model ? { model } : {}), ...options.runtime, ...changes,
  });
  const runtime = node();
  const scope = tenantScope(tenant.id);
  return {
    runtime, clock, storage, ledger, requests, confirmations, modelCalls, contexts, lookups, executed, tenant, node,
    async tell(say, changes = {}, by = runtime) {
      const input: TurnInput = typeof say === 'string' ? { kind: 'text', text: say } : say;
      const request: TurnRequest = { tenantId: tenant.id, sessionId: 's-1', customer: { id: 'cust-7', authLevel: 'authenticated' }, channel: { kind: 'web' }, locale: 'en', input, receivedAt: new Date(clock.now()).toISOString(), ...changes };
      const response = await by.run(scope, request);
      return { response, trace: await by.trace(scope, request.sessionId, response.turnId) };
    },
  };
}

/** The press on the card a reply showed, as a channel sends it back: with the value the card gave its button, which holds the id of the question. */
export function pressOn(response: TurnResponse, kind: 'confirm' | 'cancel'): TurnInput {
  const button = response.ui.flatMap((payload) => payload.actions ?? []).find((action) => action.kind === kind);
  return { kind: 'ui_action', actionId: button?.id ?? kind, ...(button?.value === undefined ? {} : { value: button.value }) };
}
export const press = (slotName: string, value: JsonValue): TurnInput => ({ kind: 'ui_action', actionId: 'fill', value: { slot: slotName, value } });
/** The id of a session is a secret: a record names it by a digest. Asked of every record of every test here, so that no path is forgotten. */
const nameless = (entry: AuditEntry): void => {
  if (/"(session:)?s-1"/.test(JSON.stringify([entry.subject, entry.data]))) throw new Error(`${entry.type} has the id of a session in it`);
};

/** What the ledger holds of one kind. */
export const audits = (h: Harness, type: string): AuditEntry[] => h.ledger.filter((entry) => entry.type === type);
