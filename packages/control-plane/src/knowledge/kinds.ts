/**
 * What of a tenant's knowledge needs a second person: every text before it is used in an answer,
 * with who may see it and until when, and every approved answer. Taking either away needs nobody
 * else. Whoever decides sees the text itself. Decision 0074.
 */
import { placesOf } from '@ameen/agent-runtime';
import { ErrorCodes, PlatformError, isPlatformError, type JsonObject, type TenantScope } from '@ameen/kernel';
import { payloadOf, type AnswerPayload, type AnswerValue, type UsePayload } from '@ameen/knowledge';
import type { ChangeKind } from '@ameen/policy';
import type { ControlPlaneDeps } from '../deps.js';
import { invalid } from '../input.js';
import { only } from '../kinds.js';

export const SOURCE_KIND = 'knowledge.source.use';
export const ANSWER_KIND = 'knowledge.answer.use';
/** Passages shown with a request. The rest is read on the page of the source. */
const SHOWN = 40;

function sourceOf(payload: JsonObject): UsePayload {
  only(payload, 'source', 'version', 'terms', 'passages', 'characters', 'hiddenParts', 'replaces');
  if (typeof payload['source'] !== 'string' || typeof payload['version'] !== 'string') throw invalid('this is not a change of this kind');
  return payload as unknown as UsePayload;
}

function answerOf(payload: JsonObject): AnswerPayload {
  only(payload, 'answer', 'value', 'replaces');
  if (typeof payload['answer'] !== 'string' || !Number.isSafeInteger(payload['replaces'])) throw invalid('this is not a change of this kind');
  return payload as unknown as AnswerPayload;
}

/** Refuses an answer to what the tenant's packs place at an action: a fixed text must not stand in for what only a system knows. */
export async function assertNoTool({ registry }: Pick<ControlPlaneDeps, 'registry'>, scope: TenantScope, questions: readonly string[]): Promise<void> {
  try {
    const at = (await placesOf(registry, scope, questions)).findIndex(({ action }) => action !== undefined);
    if (at >= 0) throw new PlatformError(ErrorCodes.VALIDATION_FAILED, `knowledge: "${questions[at]}" is answered by an action, with what a system says at that moment, and not by a fixed text`, { details: { reason: 'needs_tool' } });
  } catch (error) {
    // A tenant without packs has no action that could answer.
    if (!isPlatformError(error) || error.code !== ErrorCodes.UNAVAILABLE) throw error;
  }
}

export function knowledgeKinds(deps: ControlPlaneDeps): readonly ChangeKind[] {
  const { knowledge: { library, answers } } = deps;
  return [
    {
      kind: SOURCE_KIND, proposePermission: 'knowledge.manage', approvePermission: 'config.approve', breakGlass: false,
      subjectOf: (payload) => `knowledge:${sourceOf(payload).source}`,
      permits: async (scope, _who, payload) => library.assertUsable(scope, sourceOf(payload)),
      apply: async (scope, { payload, appliedBy }) => library.use(scope, sourceOf(payload), appliedBy),
    },
    {
      kind: ANSWER_KIND, proposePermission: 'knowledge.manage', approvePermission: 'config.approve', breakGlass: false,
      subjectOf: (payload) => `answer:${answerOf(payload).answer}`,
      async permits(scope, _who, payload) {
        const change = answerOf(payload);
        await answers.assertUsable(scope, change);
        await assertNoTool(deps, scope, change.value.questions);
      },
      async apply(scope, { payload, appliedBy }) {
        const change = answerOf(payload);
        await assertNoTool(deps, scope, change.value.questions);
        await answers.use(scope, change, appliedBy);
      },
    },
  ];
}

export const sourcePayload = async ({ knowledge }: ControlPlaneDeps, scope: TenantScope, source: string): Promise<JsonObject> => payloadOf(await knowledge.library.proposal(scope, source));

/** The terms and the text of a version, as far as it is still there. */
async function textOf({ knowledge: { library: { parts: { shelf } } } }: ControlPlaneDeps, scope: TenantScope, source: string, version: string | null, terms: unknown): Promise<object | null> {
  if (version === null) return null;
  const content = await shelf.read(scope, source, version);
  return { terms, text: content?.passages.slice(0, SHOWN).map(({ heading, text }) => (heading === '' ? text : `${heading}: ${text}`)) ?? [], ...(content && content.passages.length > SHOWN ? { passagesNotShown: content.passages.length - SHOWN } : {}) };
}

export async function sourceContent(deps: ControlPlaneDeps, scope: TenantScope, payload: JsonObject): Promise<{ readonly wanted: unknown; readonly current: unknown }> {
  const { source, version, terms, hiddenParts } = sourceOf(payload);
  const active = (await deps.knowledge.library.parts.shelf.get(scope, source))?.record.active ?? null;
  const wanted = await textOf(deps, scope, source, version, terms);
  return { current: await textOf(deps, scope, source, active?.id ?? null, active?.terms), wanted: { ...wanted, ...(hiddenParts > 0 ? { hiddenPartsLeftOut: hiddenParts } : {}) } };
}

const shownAnswer = ({ locale, questions, text, labels, expiresAt, sources }: AnswerValue): AnswerValue => ({ locale, questions, text, labels, expiresAt, sources });

export async function answerContent({ knowledge: { answers } }: ControlPlaneDeps, scope: TenantScope, payload: JsonObject): Promise<{ readonly wanted: unknown; readonly current: unknown }> {
  const { answer, value } = answerOf(payload);
  const current = (await answers.all(scope)).find(({ record }) => record.id === answer)?.record;
  return { current: current ? shownAnswer(current) : null, wanted: value };
}
