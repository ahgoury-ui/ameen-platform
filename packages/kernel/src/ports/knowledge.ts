import type { Citation, Locale } from '../contracts/common.js';
import type { UiPayload } from '../contracts/ui.js';
import type { TenantScope } from '../tenant/scope.js';

export interface RetrievalQuery {
  readonly text: string;
  readonly locale: Locale;
  readonly topK: number;
  /** Only passages carrying at least one of these labels are returned. Empty means public passages only. */
  readonly accessLabels: readonly string[];
  /** No model may be called for this question: passages are found by their words alone. */
  readonly wordsOnly?: boolean;
  /** As in `ModelRequest`: what is known to be personal in the text, for the case that it goes to a model. */
  readonly personalValues?: readonly string[];
}

export interface RetrievedPassage {
  readonly text: string;
  /** The headings it stands under in its document, outermost first, as `Gold card › Fees`. */
  readonly heading?: string;
  /** 0 to 1; higher is more relevant. */
  readonly score: number;
  readonly citation: Citation;
}

/** An answer a person approved in advance for a kind of question. */
export interface ApprovedAnswer {
  readonly id: string;
  readonly text: string;
  readonly ui: readonly UiPayload[];
  readonly citation: Citation;
  /** 0 to 1: how well the question matched. */
  readonly confidence: number;
}

/** Tenant knowledge for grounding answers. Ingestion is the knowledge module's own interface. */
export interface KnowledgePort {
  retrieve(scope: TenantScope, query: RetrievalQuery): Promise<readonly RetrievedPassage[]>;
  approvedAnswer(scope: TenantScope, question: Omit<RetrievalQuery, 'topK'>): Promise<ApprovedAnswer | undefined>;
}
