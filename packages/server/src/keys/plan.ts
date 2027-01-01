/**
 * The fields by which documents are found and ordered. They stay readable in the store's index;
 * everything else of a document is sealed, and so is every document of a collection that is not
 * named here. A question by another field is refused by the store, so a new one shows itself.
 * The whole list of what is sealed: decision 0117.
 */
import type { SealingPlan } from '@ameen/store';

const INDEXED: Readonly<Record<string, readonly string[]>> = {
  'control.bundles': ['tenantId'],
  'control.figures': ['kind', 'day'],
  'control.imports': ['order'],
  'control.invoices': ['open', 'period'],
  'control.metering': ['kind', 'period'],
  'control.plans': ['planId', 'version', 'at'],
  'evidence.packs': ['startedAt'],
  'policy.break-glass': ['review', 'createdAt'],
  'policy.changes': ['status', 'createdAt'],
  'policy.rule-sets': ['storedAt'],
  'runtime.cases': ['state', 'queue', 'since', 'endedAt'],
  'runtime.runs': ['waitsFor', 'startedAt', 'endedAt'],
  'trust.consent.records': ['subjectId', 'withdrawn'],
  'trust.consent.versions': ['purpose', 'status'],
  'trust.requests': ['subjectId', 'status', 'dueAt'],
};

export const SEALING_PLAN: SealingPlan = { indexed: (collection) => INDEXED[collection] ?? [] };
