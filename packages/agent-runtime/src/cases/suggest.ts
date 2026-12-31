/**
 * What a person may send as an answer to the customer's last message: an approved answer, and
 * passages of documents, each with its source and as it stands. Only what everybody may read is
 * looked in, because the text is meant for the customer. No model writes one, and nothing is sent
 * by itself. Decision 0123.
 */
import { cryptoRegistry, type Citation, type CryptoRegistry, type TenantScope } from '@ameen/kernel';
import { ENOUGH, withoutCards } from '../knowledge.js';
import type { RuntimeMode, RuntimeOptions } from '../types.js';
import { CASE_BOUNDS, type CaseState, type Suggested } from './types.js';

export interface Suggestion {
  /** Named again when it is sent. */
  readonly id: string;
  readonly kind: 'approved' | 'passage';
  readonly text: string;
  /** Where in its document it stands. */
  readonly heading?: string;
  /** The document says more under the same headings. */
  readonly more?: true;
  readonly source: Pick<Citation, 'sourceId' | 'title'>;
}

const MOST = 3;

/** How the text of a suggestion is known again, so that whoever sends it cannot say that it was not changed when it was. */
export const digestOfText = (text: string, crypto: Pick<CryptoRegistry, 'hash' | 'formatDigest'> = cryptoRegistry): string => crypto.formatDigest(crypto.hash('sha-256', text.trim()));

/** What the customer wrote last and not by a press. */
export const questionOf = ({ lines }: Pick<CaseState, 'lines'>): string => lines.filter(({ from, marks = [] }) => from === 'customer' && !marks.includes('press')).at(-1)?.text ?? '';

/** Up to three. A knowledge base that does not answer gives none. */
export async function suggestionsFor(knowledge: RuntimeOptions['knowledge'], scope: TenantScope, state: CaseState, mode: RuntimeMode): Promise<readonly Suggestion[]> {
  const text = questionOf(state);
  if (!knowledge || text === '') return [];
  const { locale, customerId } = state.opening;
  const nobody = { text, locale, accessLabels: [] };
  const [approved, passages] = await Promise.all([
    knowledge.approvedAnswer(scope, nobody).catch(() => undefined),
    knowledge.retrieve(scope, { ...nobody, topK: MOST, ...(mode === 'normal' ? {} : { wordsOnly: true }), personalValues: customerId === undefined ? [] : [customerId] }).catch(() => []),
  ]);
  const found: Suggestion[] = [
    ...(approved ? [{ id: `approved:${approved.id}`, kind: 'approved' as const, text: approved.text, source: sourceOf(approved.citation) }] : []),
    ...withoutCards(passages).passages.filter(({ score }) => score >= ENOUGH).map((passage): Suggestion => ({
      id: `passage:${digestOfText(passage.text).slice(-16)}`, kind: 'passage', text: passage.text.trim(), ...(passage.heading === undefined ? {} : { heading: passage.heading }), ...(passage.more ? { more: true as const } : {}), source: sourceOf(passage.citation),
    })),
  ];
  // One that is longer than a message cannot be sent as it stands, and a part of it might leave out its exception.
  return found.filter((one) => one.text.length <= CASE_BOUNDS.messageChars).slice(0, MOST);
}

const sourceOf = ({ sourceId, title }: Citation): Suggestion['source'] => ({ sourceId, ...(title === undefined ? {} : { title }) });

export const suggestedOf = (all: readonly Suggestion[]): Suggested[] => all.map(({ id, text }) => ({ id, digest: digestOfText(text) }));
