/**
 * What of a tenant's knowledge needs a second person: every text before it is used in an answer,
 * with who may see it and until when, and every approved answer. Taking either away needs nobody
 * else. Whoever decides sees the text itself. Decision 0074.
 */
import { placesOf } from '@ameen/agent-runtime';
import { ErrorCodes, PlatformError, isPlatformError, type DocumentPlace, type JsonObject, type TenantScope } from '@ameen/kernel';
import { payloadOf, type AnswerPayload, type AnswerValue, type Passage, type UsePayload } from '@ameen/knowledge';
import type { ChangeKind } from '@ameen/policy';
import type { ControlPlaneDeps } from '../deps.js';
import { invalid } from '../input.js';
import { only } from '../kinds.js';

export const SOURCE_KIND = 'knowledge.source.use';
export const ANSWER_KIND = 'knowledge.answer.use';
function sourceOf(payload: JsonObject): UsePayload {
  only(payload, 'source', 'version', 'terms', 'passages', 'characters', 'hiddenParts', 'unreadStyles', 'replaces', ...(Object.hasOwn(payload, 'pictures') ? ['pictures'] : []));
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

type Shown = Pick<Passage, 'heading' | 'text' | 'place'>;
const saidIn = ({ heading, text }: Shown): string => (heading === '' ? text : `${heading}: ${text}`);

/** Where in its file a passage stands, as whoever decides finds it there. */
function placeIn({ kind, number, to, name }: DocumentPlace): string {
  return `${kind} ${number}${to === undefined ? '' : `–${to}`}${name === undefined ? '' : ` “${name}”`}`;
}
/** A passage as whoever decides reads it. */
const lineOf = (passage: Shown): string => (passage.place === undefined ? saidIn(passage) : `[${placeIn(passage.place)}] ${saidIn(passage)}`);

/**
 * The passages of one version, those the other does not have first. A passage that occurs twice is two
 * passages. What says the same and only moved to another page is no change of the text; the page is shown as it is now.
 */
export function apart(own: readonly Shown[], other: readonly Shown[]): { readonly only: readonly string[]; readonly both: readonly string[] } {
  const left = new Map<string, number>();
  for (const text of other.map(saidIn)) left.set(text, (left.get(text) ?? 0) + 1);
  const [only, both]: [string[], string[]] = [[], []];
  for (const passage of own) {
    const count = left.get(saidIn(passage)) ?? 0;
    left.set(saidIn(passage), count - 1);
    (count > 0 ? both : only).push(lineOf(passage));
  }
  return { only, both };
}

/** What is new or changed in the text, what goes, and what stays: each whole. */
export async function sourceContent(deps: ControlPlaneDeps, scope: TenantScope, payload: JsonObject): Promise<{ readonly wanted: unknown; readonly current: unknown }> {
  const { source, version, terms, hiddenParts, unreadStyles, pictures = 0 } = sourceOf(payload);
  const { shelf } = deps.knowledge.library.parts;
  const active = (await shelf.get(scope, source))?.record.active ?? null;
  const textOf = async (id: string): Promise<readonly Shown[] | undefined> => (await shelf.read(scope, source, id))?.passages;
  const [next, now] = [await textOf(version), active ? await textOf(active.id) : []];
  const [comes, goes] = [apart(next ?? [], now ?? []), apart(now ?? [], next ?? [])];
  return {
    current: active ? { terms: active.terms, text: goes.only, unchanged: goes.both } : null,
    // All of it, whatever its length: a person approves what they could read. Where the text is gone, that is said, and the change can no longer be carried out.
    wanted: { terms, ...(hiddenParts > 0 ? { hiddenPartsLeftOut: hiddenParts } : {}), ...(unreadStyles > 0 ? { hiddenTextMayBeAmongIt: unreadStyles } : {}), ...(pictures > 0 ? { picturesNotRead: pictures } : {}), ...(next ? { text: comes.only, unchanged: comes.both } : { textGone: true }) },
  };
}

const shownAnswer = ({ locale, questions, text, labels, expiresAt, sources }: AnswerValue): AnswerValue => ({ locale, questions, text, labels, expiresAt, sources });

export async function answerContent({ knowledge: { answers } }: ControlPlaneDeps, scope: TenantScope, payload: JsonObject): Promise<{ readonly wanted: unknown; readonly current: unknown }> {
  const { answer, value } = answerOf(payload);
  const current = (await answers.all(scope)).find(({ record }) => record.id === answer)?.record;
  return { current: current ? shownAnswer(current) : null, wanted: value };
}
