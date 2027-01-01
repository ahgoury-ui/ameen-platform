/** Builds what a turn works with, and the response and the trace it ends in. */
import {
  ErrorCodes, autonomyCeiling, autonomyRank, cryptoRegistry, isoTimestamp, publicMessageFor, sessionName,
  type AutonomyLevel, type Disclosure, type ErrorCode, type JsonObject, type Tenant, type TenantScope, type TurnRequest, type TurnResponse, type TurnStatus, type TurnTrace,
} from '@ameen/kernel';
import type { ModelSession } from '@ameen/kernel';
import type { CaseOfTurn } from './cases/turn.js';
import { Halted } from './gate.js';
import { createEvidence } from './grounding/evidence.js';
import { createFixedTexts, type FixedTexts } from './grounding/fixed.js';
import type { Findings } from './intake.js';
import type { Journal } from './journal.js';
import { MIN_NAME_CHARS } from './model.js';
import type { PackView } from './pack-view.js';
import { traceOf } from './router.js';
import type { RunsOfTurn } from './runs/news.js';
import type { Switches } from './switches.js';
import { localized } from './text.js';
import type { Dialogue, Part, RuntimeLimits, RuntimeMode, RuntimeOptions, TurnContext } from './types.js';


export interface ContextParts {
  readonly session?: ModelSession;
  readonly options: RuntimeOptions;
  readonly limits: RuntimeLimits;
  readonly scope: TenantScope;
  readonly tenant: Tenant;
  readonly request: TurnRequest;
  readonly turnId: string;
  readonly journal: Journal;
  readonly view: PackView;
  readonly mode: RuntimeMode;
  readonly startedAt: number;
  readonly stamp?: string;
  readonly dialogue: Dialogue;
  readonly switches: Switches;
  readonly now: () => number;
  readonly customerName?: string;
  readonly runs?: RunsOfTurn;
  readonly cases?: CaseOfTurn;
  readonly findings: Findings;
  /** The customer's name could not be had: no model is called. */
  readonly noModel: boolean;
  readonly conversing: boolean;
  /** The last turn of the session that had ended the ordinary way when the message arrived. */
  readonly sawLast?: string;
}

/**
 * The fixed texts a turn begins with: the titles of the tenant's actions and agents, as its signed
 * packs give them, and the customer's verified name. An answer may hold each of them whole. None
 * of them is evidence, so no word and no figure of them makes a statement about the customer's data pass.
 */
function fixedOf(parts: ContextParts, locale: string, name: string | undefined): FixedTexts {
  const fixed = createFixedTexts();
  for (const action of parts.view.actions.values()) for (const title of [localized(action.title, locale), localized(action.title, 'en'), action.id]) fixed.add(title);
  for (const agent of parts.view.agents) for (const title of [localized(agent.title, locale), localized(agent.title, 'en')]) fixed.add(title);
  if (name) fixed.add(name, 'anywhere');
  return fixed;
}

function zoneOf(parts: ContextParts): string | undefined {
  try {
    const zone = parts.options.timeZone?.(parts.tenant);
    return typeof zone === 'string' && zone !== '' ? zone : undefined;
  } catch {
    return undefined;
  }
}

export function createContext(parts: ContextParts): TurnContext {
  const { options, scope, request, journal, tenant } = parts;
  const locale = tenant.locales.includes(request.locale) || tenant.locales.includes(request.locale.split('-')[0] ?? '') ? request.locale : tenant.defaultLocale;
  const ceiling = parts.mode === 'safe' ? 'L0' : autonomyCeiling(tenant.autonomyCeiling, parts.view.ceiling);
  const name = parts.customerName?.trim();
  // The time a turn may take is counted for each try: a turn that is taken up again starts long after it was received.
  const attemptAt = parts.now();
  const ctx: TurnContext = {
    options, sessionName: sessionName(options.crypto ?? cryptoRegistry, tenant.id, request.sessionId), limits: parts.limits, scope, tenant, request, turnId: parts.turnId, locale, journal, view: parts.view, ceiling, mode: parts.mode, startedAt: parts.startedAt,
    ...(name !== undefined && name.length >= MIN_NAME_CHARS ? { customerName: name } : {}), ...(parts.session ? { session: parts.session } : {}), ...(parts.runs ? { runs: parts.runs } : {}), ...(parts.cases ? { cases: parts.cases } : {}),
    modeNow: () => parts.switches.mode(scope).catch((): RuntimeMode => 'stopped'),
    attemptAt, findings: parts.findings, ...(parts.stamp === undefined ? {} : { erasureStamp: parts.stamp }), noModel: parts.noModel, conversing: parts.conversing, told: [],
    when: { now: parts.startedAt, ...(zoneOf(parts) === undefined ? {} : { zone: zoneOf(parts) as string }) },
    now: parts.now,
    dialogue: parts.dialogue,
    evidence: createEvidence(), fixed: fixedOf(parts, locale, name), ...(parts.sawLast === undefined ? {} : { sawLast: parts.sawLast }),
    modelCalls: 0, grounding: 'static', strategy: 'none', level: 'L0', tainted: false, tokens: [], systemTexts: [],
    async audit(type, subject, data) {
      await journal.step('audit', async () => {
        const actor = { kind: 'system' as const, id: 'agent-runtime' };
        const ref = await options.ledger.append(scope, { type, actor, subject, data, occurredAt: new Date(parts.now()).toISOString() });
        return ref.sequence;
      });
    },
  };
  return ctx;
}

const publicError = (code: ErrorCode) => ({ code, message: publicMessageFor(code), retryable: code === ErrorCodes.UNAVAILABLE || code === ErrorCodes.TIMEOUT });

function statusOf(parts: readonly Part[]): TurnStatus {
  const said = parts.filter(({ outcome }) => outcome !== 'queued');
  for (const status of ['needs_confirmation', 'needs_input', 'needs_step_up', 'handed_off', 'with_person'] as const) if (said.some((part) => part.status === status)) return status;
  if (said.length > 0 && said.every((part) => part.status === 'refused')) return 'refused';
  if (said.length > 0 && said.every((part) => part.status === 'failed' || part.status === 'refused')) return 'failed';
  return 'answered';
}

export function disclosureOf(view: PackView, locale: string, firstOfSession: boolean): Disclosure | undefined {
  const language = locale.split('-')[0];
  const found = view.disclosures.find((one) => one.locale === locale) ?? view.disclosures.find((one) => one.locale === language) ?? view.disclosures[0];
  return found ? { version: found.version, locale: found.locale, text: found.text, show: firstOfSession || found.show === 'every_answer' } : undefined;
}

export interface Ending {
  readonly response: TurnResponse;
  readonly trace: TurnTrace;
}

export interface Fixed {
  readonly status: TurnStatus;
  readonly text: string;
  readonly code?: ErrorCode;
  readonly guard?: string;
  readonly resumed?: number;
  readonly strategyLevel?: AutonomyLevel;
}

const timingsOf = (startedAt: number, now: number) => ({ startedAt: new Date(startedAt).toISOString(), finishedAt: new Date(Math.max(now, startedAt)).toISOString(), durationMs: Math.max(0, now - startedAt) });

/** An answer that is one fixed sentence: a refusal, a failure, a stop. */
export function fixedEnding(request: TurnRequest, turnId: string, locale: string, startedAt: number, now: number, fixed: Fixed): Ending {
  const level = fixed.strategyLevel ?? 'L0';
  const response: TurnResponse = {
    tenantId: request.tenantId, sessionId: request.sessionId, turnId, status: fixed.status, locale, text: fixed.text, ui: [], citations: [], receiptIds: [], strategyLevel: level,
    ...(fixed.code ? { error: publicError(fixed.code) } : {}), timings: timingsOf(startedAt, now),
  };
  const trace: TurnTrace = { turnId, status: fixed.status, strategy: 'none', strategyLevel: level, routes: [], modelCalls: 0, grounding: 'static', ...(fixed.guard ? { guard: fixed.guard } : {}), resumed: fixed.resumed ?? 0 };
  return { response, trace };
}

/** The one answer of a turn, from its parts. */
export function endingOf(ctx: TurnContext, parts: readonly Part[], text: string, firstOfSession: boolean): Ending {
  const status = statusOf(parts);
  const error = status === 'refused' || status === 'failed' ? (parts.find((part) => part.error)?.error ?? publicError(ErrorCodes.INTERNAL)) : undefined;
  const confirmation = parts.find((part) => part.confirmation)?.confirmation;
  const disclosure = disclosureOf(ctx.view, ctx.locale, firstOfSession);
  const level = parts.reduce<AutonomyLevel>((highest, part) => (autonomyRank(part.level) > autonomyRank(highest) ? part.level : highest), ctx.level);
  const response: TurnResponse = {
    tenantId: ctx.request.tenantId, sessionId: ctx.request.sessionId, turnId: ctx.turnId, status, locale: ctx.locale, text,
    ui: ctx.guard && ctx.grounding === 'fallback' ? [] : parts.flatMap((part) => part.ui), citations: parts.flatMap((part) => part.citations),
    ...(disclosure ? { disclosure } : {}), ...(confirmation ? { confirmation } : {}), receiptIds: parts.flatMap((part) => part.receiptIds), strategyLevel: level,
    ...(error ? { error } : {}), timings: timingsOf(ctx.startedAt, ctx.now()),
  };
  const trace: TurnTrace = {
    turnId: ctx.turnId, status, strategy: ctx.strategy, strategyLevel: level, routes: parts.map((part) => traceOf(part.route, part.outcome, part.askedSlot)),
    modelCalls: ctx.modelCalls, grounding: ctx.grounding, ...(ctx.guard ? { guard: ctx.guard } : {}), resumed: ctx.journal.resumed,
  };
  return { response, trace };
}

/** `person` is a digest: by it the retention schedule finds the turn in the index of the person. */
/** `sessionId` is the name of the session, which is no secret. */
export const traceData = (trace: TurnTrace, sessionId: string, person?: string): JsonObject => ({ trace: trace as unknown as JsonObject, sessionId, ...(person === undefined ? {} : { person }) });
export { Halted, isoTimestamp };
