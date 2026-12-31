/**
 * The summary in sentences, worded by a model, beside the facts and never in their place. It is
 * asked for once, by a job, after the case was opened: no turn waits for it. The model is given
 * the facts and the lines with everything that has the form of personal data replaced by its kind,
 * and no line that reads as an instruction. What comes back must pass the check every answer
 * passes, against exactly what the model was given; otherwise there is none. Decision 0123.
 */
import { autonomyAllows, autonomyCeiling, withTenant, type JsonObject, type JsonValue, type Tenant, type TenantScope } from '@ameen/kernel';
import { detectPersonalData } from '@ameen/model-gateway';
import { createEvidence } from '../grounding/evidence.js';
import { createFixedTexts } from '../grounding/fixed.js';
import { verifyGrounding } from '../grounding/verifier.js';
import { guardOutput, instructionTextIn } from '../guards.js';
import { RULES, SUMMARY_TASK } from '../instructions.js';
import { UNSEEN } from '../intake.js';
import { loadPackView } from '../pack-view.js';
import type { Switches } from '../switches.js';
import type { RuntimeLimits, RuntimeMode, RuntimeOptions } from '../types.js';
import type { Cases } from './cases.js';
import { openingLines, summaryOf } from './summary.js';
import type { CaseState, Deed } from './types.js';

export interface WordingDeps {
  readonly cases: Cases;
  readonly switches: Switches;
  readonly options: Pick<RuntimeOptions, 'model' | 'wording' | 'packs'>;
  readonly limits: Pick<RuntimeLimits, 'maxModelTokens' | 'modelTimeoutMs'>;
  readonly tenantOf: (scope: TenantScope) => Promise<Tenant>;
}

/** A text with every piece that has the form of personal data replaced by the name of its kind, and with the name the customer is known by here. */
export function kindsOnly(text: string, customerId?: string): string {
  let [out, from] = ['', 0];
  for (const { start, end, kind } of detectPersonalData(text)) {
    out += `${text.slice(from, start)}[${kind.toLowerCase()}]`;
    from = end;
  }
  out += text.slice(from);
  return customerId === undefined || customerId === '' ? out : out.split(customerId).join('[customer]');
}

const factsOf = ({ action, outcome, reason }: Deed): JsonObject => ({ action, outcome, ...(reason === undefined ? {} : { reason }) });
/** Whether a line reads as an instruction to a model, whoever wrote it. */
const instructs = (text: string): boolean => instructionTextIn(text) !== undefined;

/** What the model is given: `whole` is false when a line was left out of it, or was missing before. */
export function materialOf(state: CaseState): { readonly given: JsonObject; readonly whole: boolean } | undefined {
  const summary = summaryOf(state);
  if (!summary) return undefined;
  const { customerId, missing } = state.opening;
  const lines = openingLines(state);
  const fit = lines.filter(({ text }) => !instructs(text));
  const { why, done, refused, failed, unknown, passedOn, open } = summary;
  const deeds = Object.fromEntries(Object.entries({ done, refused, failed, unknown, passedOn, open }).filter(([, list]) => list.length > 0).map(([name, list]) => [name, list.map(factsOf)]));
  return {
    given: { why: why.why, ...(why.action === undefined ? {} : { action: why.action }), ...deeds, conversation: fit.map(({ from, text }) => ({ from, text: kindsOnly(text, customerId) })) as unknown as JsonValue },
    whole: missing !== true && fit.length === lines.length,
  };
}

/** Whether a model may word anything for this tenant at this moment: what holds for the answer of a turn. */
async function mayWord({ options, switches, tenantOf }: WordingDeps, scope: TenantScope): Promise<boolean> {
  if (options.wording !== 'model' || !options.model || (await switches.mode(scope).catch((): RuntimeMode => 'stopped')) !== 'normal') return false;
  const [tenant, view] = await Promise.all([tenantOf(scope), loadPackView(options.packs, scope)]);
  return autonomyAllows(autonomyCeiling(tenant.autonomyCeiling, view.ceiling), 'L1');
}

function objectionTo(text: string, given: JsonObject, system: string, finished: boolean): string | undefined {
  if (text === '') return 'empty';
  if (!finished) return 'cut_off';
  const evidence = createEvidence();
  evidence.add(given);
  const guard = guardOutput(text, { systemTexts: [system], knownDigits: evidence.runs, tokens: [] });
  if (guard) return `guard:${guard.category}`;
  return verifyGrounding(text, evidence, createFixedTexts()).grounded ? undefined : 'ungrounded';
}

/** Words the summary of a case, when it may and nobody did. A model that fails, and a text that does not pass, leave the facts as they are. */
export async function wordCase(deps: WordingDeps, scope: TenantScope, caseId: string): Promise<'done' | 'nothing' | 'gone'> {
  const { cases, options, limits } = deps;
  const state = await cases.store.read(scope, caseId);
  if (!state) return 'gone';
  const material = state.worded || state.phase === 'closed' ? undefined : materialOf(state);
  if (!material || !(await mayWord(deps, scope))) return 'nothing';
  const { given, whole } = material;
  const system = [...RULES, `- Answer in the language with the tag ${state.opening.locale}.`, SUMMARY_TASK].join('\n');
  const tenant = await deps.tenantOf(scope);
  const answer = await withTenant(tenant, async () => options.model?.generate(scope, {
    // It names no turn: nothing of the case is to be found by what was spent on it.
    task: 'compose', system, messages: [{ role: 'user', content: JSON.stringify(given) }], maxOutputTokens: limits.maxModelTokens, temperature: 0, timeoutMs: limits.modelTimeoutMs, trace: { channel: 'handoff' },
  })).catch(() => undefined);
  if (!answer) return 'nothing';
  const text = answer.content.replace(UNSEEN, '').trim();
  const objection = objectionTo(text, given, system, answer.finishReason === 'stop');
  if (objection !== undefined) {
    await cases.audit(scope, caseId, 'runtime.case.summary', { worded: false, reason: objection });
    return 'nothing';
  }
  let written = false;
  await cases.change(scope, caseId, async (now) => {
    written = !now.worded && now.phase !== 'closed';
    if (!written) return undefined;
    await cases.audit(scope, caseId, 'runtime.case.summary', { worded: true, whole, model: answer.route.modelRef });
    return [{ type: 'worded', data: { text, whole, model: answer.route.modelRef } }];
  });
  return written ? 'done' : 'nothing';
}
