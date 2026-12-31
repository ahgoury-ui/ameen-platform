/**
 * Everything the platform says about itself in traces, metrics and logs: a closed list. A name that
 * is not here cannot be written, and a value is kept only when it has the form its name asks for, so
 * a sentence, a question, an answer or an address has no place to go. `gen_ai.*`, `http.*`, `url.*`
 * and `error.type` are names of the OpenTelemetry semantic conventions (docs/decisions/0110); names
 * of our own begin with `ameen.`. Alerts and dashboards are checked against these tables.
 */
import { isTenantId } from '../tenant/scope.js';

/**
 * The form of a value.
 * `word`: one name the platform, a pack or the operator gave; it has a letter and no space. A name
 * that somebody at a tenant gave is none: an action of a tenant's own is said to be that, and not
 * which one. `name`: the same with the signs of model names. `id`: made by the platform's own
 * generator. `tenant`: the id of a tenant, as the kernel takes it.
 */
export type AttributeForm = 'tenant' | 'word' | 'name' | 'id' | 'count' | 'number' | 'flag' | readonly string[];

const OUTCOMES = ['executed', 'failed', 'denied', 'declined', 'confirmation_required', 'step_up_required', 'escalated'] as const;

export const TELEMETRY_ATTRIBUTES = Object.freeze({
  'gen_ai.operation.name': ['invoke_workflow', 'chat', 'embeddings', 'execute_tool', 'retrieval'],
  'gen_ai.provider.name': 'word',
  'gen_ai.request.model': 'name',
  'gen_ai.retrieval.top_k': 'count',
  'gen_ai.token.modality': ['text'],
  'gen_ai.tool.name': 'word',
  'gen_ai.usage.cache_read.input_tokens': 'count',
  'gen_ai.usage.input_tokens': 'count',
  'gen_ai.usage.output_tokens': 'count',
  /** The platform's own code or reason. Never a message. */
  'error.type': 'word',
  'http.request.method': ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD', '_OTHER'],
  'http.response.status_code': 'count',
  'http.route': ['/v1/chat', '/v1/chat/stream', '/v1/chat/confirm', '/v1/chat/messages', '/v1/disclosure', '/v1/consent', '/widget', '/admin', 'other'],
  'url.scheme': ['http'],
  /** Put on everything by the adapter, from the tenant's flow. What belongs to no tenant has the platform's own id. */
  'ameen.tenant.id': 'tenant',
  /** The kind of the channel, such as `web`. Put on everything inside a turn by the adapter. */
  'ameen.channel': 'word',
  'ameen.turn.id': 'id',
  'ameen.turn.status': ['answered', 'needs_input', 'needs_confirmation', 'needs_step_up', 'handed_off', 'with_person', 'refused', 'failed'],
  'ameen.turn.strategy': ['fast', 'routed', 'planned', 'confirmation', 'none'],
  'ameen.turn.level': ['L0', 'L1', 'L2', 'L3', 'L4'],
  'ameen.turn.grounding': ['verified', 'template', 'fallback', 'static'],
  'ameen.turn.guard': 'word',
  'ameen.turn.model_calls': 'count',
  'ameen.turn.resumed': 'count',
  /** The turn is counted elsewhere: the message was delivered before and is given the answer of then, or another node ends the turn. */
  'ameen.turn.repeated': 'flag',
  'ameen.action.access': ['read', 'write'],
  'ameen.action.executor': 'word',
  'ameen.action.outcome': OUTCOMES,
  'ameen.action.risk': ['low', 'medium', 'high', 'critical'],
  'ameen.check.name': ['input', 'answer'],
  'ameen.check.result': ['passed', 'rejected'],
  'ameen.check.reason': 'word',
  'ameen.knowledge.found': 'count',
  'ameen.knowledge.kind': ['passages', 'approved_answer'],
  'ameen.policy.effect': ['allow', 'deny', 'confirm', 'step_up', 'escalate'],
  'ameen.model.attempts': 'count',
  /** The answer was kept from before, and no model was asked. */
  'ameen.model.cached': 'flag',
  'ameen.model.cost': 'number',
  'ameen.model.currency': 'word',
  /** The provider gave no count: tokens and cost are the most the call can have used. */
  'ameen.model.estimated': 'flag',
  /** Whether another route had been tried before and gave no answer. */
  'ameen.model.fallback': 'flag',
  'ameen.model.outcome': ['served', 'failed', 'abandoned'],
  'ameen.model.route': 'word',
  'ameen.model.task': 'word',
  'ameen.incident': 'word',
  /** The number of a request to the API, as its answer gives it when it failed. */
  'ameen.request.id': 'id',
  /** What a line of the log measures or names, beside the above. */
  'ameen.count': 'count',
  'ameen.since': 'count',
  'ameen.duration_ms': 'count',
  'ameen.stage': 'word',
  'ameen.queue': 'word',
  'ameen.ledger': 'word',
  'ameen.pack': 'word',
  'ameen.mode': ['normal', 'safe', 'stopped'],
  'ameen.clean': 'flag',
  'ameen.outcome': 'word',
  'ameen.format': 'word',
  'ameen.role': ['all', 'edge', 'worker'],
  'ameen.store': ['memory', 'sqlite', 'postgres'],
  'ameen.telemetry.signal': ['traces', 'metrics', 'logs'],
  'ameen.telemetry.loss': ['queue_full', 'unsent', 'refused'],
  'otel.metric.overflow': 'flag',
} satisfies Record<string, AttributeForm>);

export type TelemetryAttributeName = keyof typeof TELEMETRY_ATTRIBUTES;

export interface SpanRule {
  /** The attribute whose value stands behind the name, as in `chat <model>`. */
  readonly of?: TelemetryAttributeName;
  /** `client`: something outside this process is asked. */
  readonly kind: 'internal' | 'client';
  readonly operation?: string;
  /** The histogram that is given the time each such span took. */
  readonly duration?: HistogramName;
  /** A flag. A span that has it is given no time there: what it tells of has its own. */
  readonly unless?: TelemetryAttributeName;
}

const SECONDS = [0.01, 0.02, 0.04, 0.08, 0.16, 0.32, 0.64, 1.28, 2.56, 5.12, 10.24, 20.48, 40.96, 81.92] as const;
const TURN_SECONDS = [0.1, 0.2, 0.4, 0.8, 1.6, 3.2, 6.4, 12.8, 25.6, 51.2, 102.4, 204.8, 409.6, 900, 1800, 3600, 7200, 14_400, 43_200, 86_400] as const;
const HTTP_SECONDS = [0.005, 0.01, 0.025, 0.05, 0.075, 0.1, 0.25, 0.5, 0.75, 1, 2.5, 5, 7.5, 10] as const;
const TOKENS = [1, 4, 16, 64, 256, 1024, 4096, 16_384, 65_536, 262_144, 1_048_576, 4_194_304, 16_777_216, 67_108_864] as const;

export interface MetricRule {
  readonly kind: 'counter' | 'gauge' | 'histogram';
  /** In UCUM, as OpenTelemetry writes units. */
  readonly unit: string;
  readonly description: string;
  /** What a series is told apart by, beside the tenant, which every one has. Never a turn, a conversation or a customer. */
  readonly labels: readonly TelemetryAttributeName[];
  readonly buckets?: readonly number[];
}

const MODEL = ['gen_ai.operation.name', 'gen_ai.provider.name', 'gen_ai.request.model', 'ameen.channel'] as const;

export const TELEMETRY_METRICS = Object.freeze({
  'gen_ai.invoke_agent.duration': { kind: 'histogram', unit: 's', buckets: TURN_SECONDS, description: 'Time a turn took, from the message to its answer. Each turn once, as in ameen.turns.', labels: ['gen_ai.operation.name', 'ameen.channel', 'error.type'] },
  'gen_ai.client.inference.duration': { kind: 'histogram', unit: 's', buckets: SECONDS, description: 'Time a model took on one route, repeated attempts included.', labels: [...MODEL, 'error.type'] },
  'gen_ai.client.embeddings.duration': { kind: 'histogram', unit: 's', buckets: SECONDS, description: 'Time an embedding model took on one route, repeated attempts included.', labels: [...MODEL, 'error.type'] },
  'gen_ai.execute_tool.duration': { kind: 'histogram', unit: 's', buckets: SECONDS, description: 'Time a business system took to carry out an action.', labels: ['gen_ai.operation.name', 'gen_ai.tool.name', 'ameen.channel', 'error.type'] },
  'gen_ai.retrieval.duration': { kind: 'histogram', unit: 's', buckets: SECONDS, description: 'Time a search in the knowledge of a tenant took.', labels: ['gen_ai.operation.name', 'ameen.channel', 'error.type'] },
  'gen_ai.client.inference.usage.input_tokens': { kind: 'counter', unit: '{token}', description: 'Tokens sent to models, as their providers counted them.', labels: [...MODEL, 'gen_ai.token.modality'] },
  'gen_ai.client.inference.usage.output_tokens': { kind: 'counter', unit: '{token}', description: 'Tokens models answered with, as their providers counted them.', labels: [...MODEL, 'gen_ai.token.modality'] },
  'gen_ai.client.inference.usage.cache_read.input_tokens': { kind: 'counter', unit: '{token}', description: 'Tokens sent that the provider had kept.', labels: [...MODEL, 'gen_ai.token.modality'] },
  'gen_ai.client.embeddings.operation.input_tokens': { kind: 'histogram', unit: '{token}', buckets: TOKENS, description: 'Tokens of one call to an embedding model.', labels: MODEL },
  'http.server.request.duration': { kind: 'histogram', unit: 's', buckets: HTTP_SECONDS, description: 'Time a request to the API took.', labels: ['http.request.method', 'http.route', 'http.response.status_code', 'url.scheme', 'error.type'] },
  'ameen.turns': { kind: 'counter', unit: '{turn}', description: 'Turns that ended.', labels: ['ameen.channel', 'ameen.turn.status', 'ameen.turn.strategy'] },
  'ameen.checks': { kind: 'counter', unit: '{check}', description: 'Checks of a message on its way in and of an answer on its way out.', labels: ['ameen.channel', 'ameen.check.name', 'ameen.check.result', 'ameen.check.reason'] },
  'ameen.action.requests': { kind: 'counter', unit: '{request}', description: 'Requests to the action gateway and answers to its confirmations, by what became of them.', labels: ['ameen.channel', 'gen_ai.tool.name', 'ameen.action.access', 'ameen.action.outcome', 'error.type'] },
  'ameen.model.calls': { kind: 'counter', unit: '{call}', description: 'Calls to the model gateway, by the route that served or was tried last.', labels: [...MODEL, 'ameen.model.task', 'ameen.model.outcome', 'ameen.model.fallback', 'ameen.model.cached', 'error.type'] },
  'ameen.model.cost': { kind: 'counter', unit: '1', description: 'What calls to models cost, in the currency the series names.', labels: [...MODEL, 'ameen.model.currency', 'ameen.model.estimated'] },
  'ameen.model.estimated_tokens': { kind: 'counter', unit: '{token}', description: 'The most tokens that calls can have used whose provider gave no count.', labels: MODEL },
  'ameen.incidents': { kind: 'counter', unit: '{incident}', description: 'What nobody would otherwise hear of, such as a lost record or a checkpoint that failed.', labels: ['ameen.incident'] },
  'ameen.actions.unfinished': { kind: 'gauge', unit: '{action}', description: 'Writes in the systems of tenants whose outcome nobody knows, at the last round.', labels: [] },
  'ameen.security_export.failing': { kind: 'gauge', unit: 's', description: 'How long the SIEM of a tenant has taken no security events. 0 where it takes them.', labels: [] },
  'ameen.telemetry.lost': { kind: 'counter', unit: '{record}', description: 'Spans, points and log records that did not reach the collector.', labels: ['ameen.telemetry.signal', 'ameen.telemetry.loss'] },
} as const satisfies Record<string, MetricRule>);

export type MetricName = keyof typeof TELEMETRY_METRICS;
type OfKind<K extends MetricRule['kind']> = { [N in MetricName]: (typeof TELEMETRY_METRICS)[N]['kind'] extends K ? N : never }[MetricName];
export type CounterName = OfKind<'counter'>;
export type GaugeName = OfKind<'gauge'>;
export type HistogramName = OfKind<'histogram'>;

export const TELEMETRY_SPANS = Object.freeze({
  /** A turn: the platform decides the order of its steps, so it is a workflow in the words of the conventions, and no agent. */
  invoke_workflow: { kind: 'internal', operation: 'invoke_workflow', duration: 'gen_ai.invoke_agent.duration', unless: 'ameen.turn.repeated' },
  chat: { kind: 'client', operation: 'chat', of: 'gen_ai.request.model', duration: 'gen_ai.client.inference.duration' },
  embeddings: { kind: 'client', operation: 'embeddings', of: 'gen_ai.request.model', duration: 'gen_ai.client.embeddings.duration' },
  /** A business system carries an action out. A request that ended before that has none below it. */
  execute_tool: { kind: 'internal', operation: 'execute_tool', of: 'gen_ai.tool.name', duration: 'gen_ai.execute_tool.duration' },
  retrieval: { kind: 'internal', operation: 'retrieval', duration: 'gen_ai.retrieval.duration' },
  /** A request to the action gateway, with everything that is checked before and written after. */
  'ameen.action': { kind: 'internal', of: 'gen_ai.tool.name' },
  'ameen.policy': { kind: 'internal' },
  'ameen.check': { kind: 'internal', of: 'ameen.check.name' },
} as const satisfies Record<string, SpanRule>);

export type SpanName = keyof typeof TELEMETRY_SPANS;

const FORMS: Readonly<Record<'word' | 'name' | 'id', RegExp>> = {
  word: /^(?=.*[A-Za-z])[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/,
  name: /^(?=.*[A-Za-z])[A-Za-z0-9][A-Za-z0-9_.:/-]{0,199}$/,
  id: /^[a-z][a-z0-9]{0,15}_[0-9a-hjkmnp-tv-z]{26}$/,
};

/** The value when it has the form, and nothing otherwise. */
export function telemetryValue(form: AttributeForm, value: unknown): string | number | boolean | undefined {
  if (typeof form !== 'string') return typeof value === 'string' && form.includes(value) ? value : undefined;
  if (form === 'tenant') return isTenantId(value) ? value : undefined;
  if (form === 'flag') return typeof value === 'boolean' ? value : undefined;
  if (form === 'count') return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
  if (form === 'number') return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
  return typeof value === 'string' && FORMS[form].test(value) ? value : undefined;
}
