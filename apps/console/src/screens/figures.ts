/** What models cost and how conversations went, by the day. Every bar stands beside its number, so that nothing is said by a length or a color alone. */
import { col, get, type Field, type Screen } from '../definition.js';

const DAYS: Field = { name: 'days', label: 'l.period', kind: 'choice', choices: ['7', '30', '90'], start: '30' };
const COSTS = get('/costs');
const QUALITY = get('/quality');

export const figureScreens: readonly Screen[] = [
  {
    id: 'costs', level: 'tenant', group: 'rules', title: 's.costs', intro: 'i.costs',
    blocks: [
      {
        kind: 'list', id: 'budget', title: 's.budget', hint: 'h.budget', read: COSTS, items: 'budget',
        columns: [col('l.period', 'id', 'state'), col('l.tokens', 'tokens', 'count'), col('l.tokenLimit', 'tokenLimit', 'count'), col('l.ofTokenLimit', 'ofTokens', 'share'), col('l.cost', 'cost'), col('l.costLimit', 'costLimit'), col('l.ofCostLimit', 'ofCost', 'share')],
      },
      {
        kind: 'facts', id: 'sum', title: 's.costSum', hint: 'h.costSum', read: COSTS,
        facts: [col('l.cost', 'total.cost'), col('l.tokens', 'total.tokens', 'count'), col('l.tokensIn', 'total.inputTokens', 'count'), col('l.tokensOut', 'total.outputTokens', 'count'), col('l.calls', 'total.calls', 'count'), col('l.failedCalls', 'total.failed', 'count'), col('l.estimatedTokens', 'total.estimatedTokens', 'count'), col('l.unpricedTokens', 'total.unpricedTokens', 'count'), col('l.timeZone', 'timeZone'), col('l.allCounted', 'complete', 'flag')],
      },
      {
        kind: 'list', id: 'days', title: 's.costDays', hint: 'h.costDays', read: COSTS, items: 'days', filters: [DAYS],
        columns: [col('l.day', 'day', 'day'), col('l.cost', 'cost'), col('l.tokens', 'tokens', 'count'), col('l.ofBusiest', 'ofBusiest', 'share'), col('l.ofDailyBudget', 'ofBudget', 'share'), col('l.calls', 'calls', 'count'), col('l.failedCalls', 'failed', 'count')],
      },
      {
        kind: 'list', id: 'models', title: 's.costModels', hint: 'h.costModels', read: COSTS, items: 'models', filters: [DAYS],
        columns: [col('l.model', 'model', 'code'), col('l.provider', 'provider', 'code'), col('l.channel', 'channel', 'state'), col('l.cost', 'cost'), col('l.currency', 'currency'), col('l.tokens', 'tokens', 'count'), col('l.ofAllTokens', 'ofTokens', 'share'), col('l.calls', 'calls', 'count'), col('l.fallbackCalls', 'fallback', 'count'), col('l.failedCalls', 'failed', 'count'), col('l.cachedCalls', 'cached', 'count')],
      },
    ],
  },
  {
    id: 'quality', level: 'tenant', group: 'watch', title: 's.quality', intro: 'i.quality',
    blocks: [
      {
        kind: 'facts', id: 'sum', title: 's.qualitySum', hint: 'h.qualitySum', read: QUALITY,
        facts: [col('l.answeredShare', 'total.answeredShare', 'share'), col('l.handedOffShare', 'total.handedOffShare', 'share'), col('l.turns', 'total.turns', 'count'), col('l.heldBack', 'total.heldBack', 'count'), col('l.blocked', 'total.blocked', 'count'), col('l.failedTurns', 'total.failed', 'count'), col('l.timeZone', 'timeZone'), col('l.allCounted', 'complete', 'flag')],
      },
      {
        kind: 'list', id: 'days', title: 's.qualityDays', hint: 'h.qualityDays', read: QUALITY, items: 'days', filters: [DAYS],
        columns: [col('l.day', 'day', 'day'), col('l.turns', 'turns', 'count'), col('l.answeredShare', 'answeredShare', 'share'), col('l.handedOffShare', 'handedOffShare', 'share'), col('l.answeredTurns', 'answered', 'count'), col('l.handedOff', 'handedOff', 'count'), col('l.asked', 'asked', 'count'), col('l.refusedTurns', 'refused', 'count'), col('l.failedTurns', 'failed', 'count'), col('l.heldBack', 'heldBack', 'count'), col('l.blocked', 'blocked', 'count')],
      },
      {
        kind: 'list', id: 'evaluations', title: 's.evaluations', hint: 'h.evaluations', read: get('/quality/evaluations'),
        columns: [col('l.madeAt', 'madeAt', 'time'), col('l.pack', 'pack', 'code'), col('l.version', 'version', 'code'), col('l.model', 'model', 'code'), col('l.language', 'language', 'state'), col('l.rightShare', 'share', 'share'), col('l.right', 'right', 'count'), col('l.ofCases', 'total', 'count'), col('l.verdict', 'verdict', 'state'), col('l.signature', 'signed', 'state')],
      },
    ],
  },
];
