/** Knowledge in a bundle: the sources in use with their text, and the approved answers. What waits for a second person is work in progress and is not in it. */
import type { JsonObject, JsonValue } from '@ameen/kernel';
import { asJson } from '../bundle/format.js';
import { listOf, same, type PartOf } from '../bundle/part.js';
import { invalid } from '../input.js';
import { apart, assertNoTool, picturesOf } from './kinds.js';

const REASON = 'not in the bundle that was put in force';
const idOf = (item: JsonObject): string => String(item['id']);
const byId = (a: JsonObject, b: JsonObject): number => (idOf(a) < idOf(b) ? -1 : idOf(a) > idOf(b) ? 1 : 0);
const sides = (value: JsonValue): { readonly sources: JsonObject[]; readonly answers: JsonObject[] } => {
  const { sources, answers, ...rest } = value as JsonObject;
  if (!Array.isArray(sources) || !Array.isArray(answers) || Object.keys(rest).length > 0) throw invalid('the part knowledge of the bundle is not usable');
  return { sources: listOf(sources as JsonValue), answers: listOf(answers as JsonValue) };
};

/** One source as it is read: its terms, the passages the other side does not have, and those it has too, each whole. */
function sourceShown(source: JsonObject, other: JsonObject | undefined): JsonObject {
  const { id: _id, passages, hiddenParts, unreadStyles, pictures, scanned, ...rest } = source;
  const passagesOf = (one: JsonValue | undefined): Parameters<typeof apart>[0] => listOf(one ?? []) as unknown as Parameters<typeof apart>[0];
  const { only, both } = apart(passagesOf(passages), passagesOf(other?.['passages']));
  return asJson({ ...rest, hiddenPartsLeftOut: hiddenParts, placesInDoubt: unreadStyles, ...(pictures === undefined ? {} : { picturesNotRead: pictures }), ...picturesOf(scanned as unknown as Parameters<typeof picturesOf>[0]), text: only, unchanged: both }) as JsonObject;
}

/** Both sides by name, and of what is the same on both the names alone: whoever decides reads all text that comes and all that goes, and is not shown text as new because something was put before it. */
function shown(current: JsonValue, wanted: JsonValue): { readonly current: JsonValue; readonly wanted: JsonValue } {
  const [have, want] = [sides(current), sides(wanted)];
  const view = (own: ReturnType<typeof sides>, other: ReturnType<typeof sides>): JsonValue => {
    const differs = (list: readonly JsonObject[], others: readonly JsonObject[]): JsonObject[] => list.filter((item) => !others.some((one) => same(one, item)));
    const stays = [...own.sources.filter((item) => other.sources.some((one) => same(one, item))).map((item) => `source ${idOf(item)}`), ...own.answers.filter((item) => other.answers.some((one) => same(one, item))).map((item) => `answer ${idOf(item)}`)];
    return asJson({
      sources: Object.fromEntries(differs(own.sources, other.sources).map((item) => [idOf(item), sourceShown(item, other.sources.find((one) => idOf(one) === idOf(item)))])),
      answers: Object.fromEntries(differs(own.answers, other.answers).map(({ id, ...item }) => [String(id), item])),
      staysAsItIs: stays,
    });
  };
  return { current: view(have, want), wanted: view(want, have) };
}

export const knowledgePart: PartOf = (deps) => {
  const { library, answers } = deps.knowledge;
  const known = (item: JsonObject, list: readonly JsonObject[]): boolean => list.some((one) => same(one, item));
  return {
    name: 'knowledge', maker: 'knowledge.manage', checker: 'config.approve', reader: 'config.read', shown,
    collect: async (scope) => ({
      sources: (await library.exported(scope)).map(asJson).sort(byId),
      answers: [...(await answers.exported(scope))].sort(byId),
    }),
    async permits(scope, _who, wanted) {
      const want = sides(wanted);
      for (const source of want.sources) library.checkExport(source);
      for (const answer of want.answers) await assertNoTool(deps, scope, answers.checkExport(answer).value.questions);
    },
    async apply({ scope, actor }, wanted, current) {
      const [want, have] = [sides(wanted), sides(current)];
      for (const id of have.sources.map(idOf).filter((one) => !want.sources.some((source) => idOf(source) === one))) await library.withdraw(scope, id, { by: actor, reason: REASON });
      for (const source of want.sources) if (!known(source, have.sources)) await library.restore(scope, source, actor);
      // An answer rests on a version of a source: where that was replaced, it is approved again with the bundle.
      const states = await answers.states(scope);
      for (const id of states.keys()) if (!want.answers.some((answer) => idOf(answer) === id)) await answers.withdraw(scope, id, { by: actor, reason: REASON });
      for (const answer of want.answers) if (!known(answer, have.answers) || !['given', 'expired'].includes(states.get(idOf(answer)) ?? '')) await answers.restore(scope, answer, actor);
    },
  };
};
