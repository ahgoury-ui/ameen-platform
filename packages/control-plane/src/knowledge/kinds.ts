/**
 * What of a tenant's knowledge needs a second person: every text before it is used in an answer,
 * with who may see it and until when, and every approved answer. Taking either away needs nobody
 * else. Whoever decides sees the text itself. Decision 0074.
 */
import { placesOf } from '@ameen/agent-runtime';
import { ErrorCodes, PlatformError, isPlatformError, type DocumentPlace, type JsonObject, type TenantScope } from '@ameen/kernel';
import { assertCompared, payloadOf, type AnswerPayload, type AnswerValue, type Passage, type UsePayload, type Version } from '@ameen/knowledge';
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

/**
 * A figure read from a picture can be wrong and look right. So nobody asks for such a text, approves
 * it or puts it to use before each of its figures was compared with the picture (decision 0085). This
 * holds whatever a screen showed, and the library holds to it once more where the change is made.
 */
async function assertUsable({ knowledge: { library } }: ControlPlaneDeps, scope: TenantScope, payload: UsePayload): Promise<void> {
  await library.assertUsable(scope, payload);
  assertCompared((await library.parts.shelf.need(scope, payload.source)).record.waiting);
}

export function knowledgeKinds(deps: ControlPlaneDeps): readonly ChangeKind[] {
  const { knowledge: { library, answers } } = deps;
  return [
    {
      kind: SOURCE_KIND, proposePermission: 'knowledge.manage', approvePermission: 'config.approve', breakGlass: false,
      subjectOf: (payload) => `knowledge:${sourceOf(payload).source}`,
      permits: async (scope, _who, payload) => assertUsable(deps, scope, sourceOf(payload)),
      async apply(scope, { payload, appliedBy }) {
        await assertUsable(deps, scope, sourceOf(payload));
        await library.use(scope, sourceOf(payload), appliedBy);
      },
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

type Shown = Pick<Passage, 'heading' | 'text' | 'place' | 'certainty'>;
const saidIn = ({ heading, text }: Shown): string => (heading === '' ? text : `${heading}: ${text}`);

/** Where in its file a passage stands, as whoever decides finds it there. */
function placeIn({ kind, number, to, name }: DocumentPlace): string {
  return `${kind} ${number}${to === undefined ? '' : `–${to}`}${name === undefined ? '' : ` “${name}”`}`;
}
/** A passage as whoever decides reads it. */
function lineOf(passage: Shown): string {
  const { place, certainty } = passage;
  const from = [...(place === undefined ? [] : [placeIn(place)]), ...(certainty === undefined ? [] : [`read from a picture, ${certainty} %`])];
  return from.length === 0 ? saidIn(passage) : `[${from.join('; ')}] ${saidIn(passage)}`;
}

/** What of a text was read from pictures, for whoever decides. The pictures are shown beside it by the console. */
export function picturesOf(scanned: { readonly pages: readonly number[]; readonly notRead: readonly number[]; readonly figures: number; readonly open: number } | undefined, of: JsonObject = {}): JsonObject {
  if (!scanned) return {};
  const { pages, notRead, figures, open } = scanned;
  return { readFromPictures: { ...of, pages: [...pages], pagesNotRead: [...notRead], figures, figuresNotCompared: open, warning: 'A figure can be missing altogether: under a stamp, at the edge of the paper, or where nothing certain was read. Compare the text with the picture.' } };
}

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
  const { active = null, waiting = null } = (await shelf.get(scope, source))?.record ?? {};
  const sides: readonly (Version | null)[] = [waiting, active];
  const textOf = async (id: string): Promise<readonly Shown[] | undefined> => (await shelf.read(scope, source, id))?.passages;
  const [next, now] = [await textOf(version), active ? await textOf(active.id) : []];
  const [comes, goes] = [apart(next ?? [], now ?? []), apart(now ?? [], next ?? [])];
  return {
    current: active ? { terms: active.terms, text: goes.only, unchanged: goes.both } : null,
    // All of it, whatever its length: a person approves what they could read. Where the text is gone, that is said, and the change can no longer be carried out.
    wanted: { terms, ...(hiddenParts > 0 ? { hiddenPartsLeftOut: hiddenParts } : {}), ...(unreadStyles > 0 ? { placesInDoubt: unreadStyles } : {}), ...(pictures > 0 ? { picturesNotRead: pictures } : {}), ...picturesOf(sides.find((one) => one?.id === version)?.scanned, { source, version }), ...(next ? { text: comes.only, unchanged: comes.both } : { textGone: true }) },
  };
}

const shownAnswer = ({ locale, questions, text, labels, expiresAt, sources }: AnswerValue): AnswerValue => ({ locale, questions, text, labels, expiresAt, sources });

export async function answerContent({ knowledge: { answers } }: ControlPlaneDeps, scope: TenantScope, payload: JsonObject): Promise<{ readonly wanted: unknown; readonly current: unknown }> {
  const { answer, value } = answerOf(payload);
  const current = (await answers.all(scope)).find(({ record }) => record.id === answer)?.record;
  return { current: current ? shownAnswer(current) : null, wanted: value };
}
