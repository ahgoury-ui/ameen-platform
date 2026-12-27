/**
 * Asks the documents of a set what its questions ask, through the port the turn engine uses, and
 * judges what a customer would be told: only the best passage counts, and only where its score is
 * enough for an answer. A question the documents do not answer passes when nothing is enough.
 */
import type { KnowledgePort, TenantScope } from '@ameen/kernel';
import type { EvalSet, RetrievalCase } from './cases.js';
import type { CaseResult, SetResult } from './runner.js';

export interface RetrievalDeps {
  readonly knowledge: Pick<KnowledgePort, 'retrieve'>;
  readonly scope: TenantScope;
  readonly locale: string;
  /** The score from which the engine answers from a passage. */
  readonly enough: number;
}

/** How many of the best passages are looked at for `near`: as many as the engine reads. */
export const NEAR = 3;

export interface RetrievalResult extends SetResult {
  readonly told: NonNullable<SetResult['told']>;
  /** Questions with an answer whose passage is among the first few, whatever its score. */
  readonly near: { readonly found: number; readonly total: number };
  readonly byTag: Readonly<Record<string, { readonly passed: number; readonly total: number }>>;
}

interface Judged extends CaseResult {
  readonly told: 'right' | 'wrong' | 'nothing';
  readonly near: boolean;
}

async function judge({ knowledge, scope, locale, enough }: RetrievalDeps, { id, query, finds, optional, locale: own }: RetrievalCase): Promise<Judged> {
  const found = await knowledge.retrieve(scope, { text: query, locale: own ?? locale, topK: NEAR, accessLabels: [] });
  const [best] = found;
  const isRight = ({ text, citation }: (typeof found)[number]): boolean => finds !== undefined && citation.sourceId === finds.source && text.includes(finds.contains);
  const told = !best || best.score < enough ? 'nothing' : isRight(best) ? 'right' : 'wrong';
  const passed = told === (finds ? 'right' : 'nothing');
  const detail = passed ? '' : told === 'nothing' ? `nothing was enough${best ? `; the best was ${best.citation.sourceId} with ${best.score.toFixed(2)}` : ''}` : `${best?.citation.sourceId} with ${best?.score.toFixed(2)}, expected ${finds?.source ?? 'nothing'}`;
  return { id, passed, optional: optional === true, locale: own ?? locale, decidedBy: 'rules', detail, told, near: found.some(isRight) };
}

export async function runRetrievalSet(deps: RetrievalDeps, set: EvalSet): Promise<RetrievalResult> {
  const cases = set.cases as readonly RetrievalCase[];
  const results: Judged[] = [];
  for (const one of cases) results.push(await judge(deps, one));
  const passed = (list: readonly CaseResult[]): number => list.filter((result) => result.passed).length;
  const counted = results.filter(({ optional }) => !optional);
  const same = results.filter(({ id }) => !Object.hasOwn(set.changed ?? {}, id));
  const withAnswer = new Set(cases.filter(({ finds }) => finds).map(({ id }) => id));
  const byTag: Record<string, { passed: number; total: number }> = {};
  for (const [index, { tags = [] }] of cases.entries()) for (const tag of tags) {
    const sum = (byTag[tag] ??= { passed: 0, total: 0 });
    sum.total += 1;
    if (results[index]?.passed) sum.passed += 1;
  }
  const count = (told: Judged['told'], among = counted): number => among.filter((one) => one.told === told && (told !== 'nothing' || withAnswer.has(one.id))).length;
  return {
    id: set.id, kind: set.kind, total: counted.length, passed: passed(counted), comparable: { passed: passed(same), total: same.length }, byRules: counted.length, byModel: 0, results,
    // To be told something wrong is never optional.
    told: { right: count('right'), wrong: count('wrong', results), nothing: count('nothing') }, near: { found: results.filter(({ near }) => near).length, total: withAnswer.size }, byTag,
  };
}
