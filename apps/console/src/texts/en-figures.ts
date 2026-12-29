/** Texts of the views of cost and quality. */
export const enFigures = {
  's.costs': 'Cost', 'i.costs': 'What the calls to language models used and cost, by day, by model and by kind of channel. Counted from the records of this tenant, with the prices the operator has set.',
  's.budget': 'Budget', 'h.budget': 'What is used of the budget that holds now, with what is set aside for calls that still run. When either limit is reached, no model is called until the period is over.',
  's.costSum': 'Last 30 days', 'h.costSum': 'Tokens without a price belong to models for which the operator has set none. Estimated tokens are the most a call could have used, where the provider did not count.',
  's.costDays': 'By day', 'h.costDays': 'Newest first, 30 days unless you choose. A day begins where the day of the budget begins. Shares of the budget are of the one that holds now.',
  's.costModels': 'By model and channel', 'h.costModels': 'The most tokens first. The channel is not known for calls before it was recorded, and for work that no customer asked for, such as preparing documents.',
  's.quality': 'Quality', 'i.quality': 'How messages of customers ended, and how the packs did when models were examined. These are counts: no message and no customer is shown.',
  's.qualitySum': 'Last 30 days', 'h.qualitySum': 'Shares are of the messages that came to an end. A message that was answered with a question back is still under way.',
  's.qualityDays': 'By day', 'h.qualityDays': 'Newest first, 30 days unless you choose. Held back are drafts in which the platform\'s own check found a statement without ground: they did not reach the customer. One message can have more than one.',
  's.evaluations': 'Evaluations', 'h.evaluations': 'What each signed report found for your packs, by model and language, newest first. A report whose signature is not valid counts as none.',
  'l.period': 'Period', 'l.day': 'Day', 'l.tokens': 'Tokens', 'l.tokenLimit': 'Limit of tokens', 'l.ofTokenLimit': 'Used of the tokens', 'l.costLimit': 'Limit of cost', 'l.ofCostLimit': 'Used of the cost',
  'l.calls': 'Calls', 'l.failedCalls': 'Failed calls', 'l.fallbackCalls': 'Stepped in for another', 'l.cachedCalls': 'Answered from the cache', 'l.estimatedTokens': 'Estimated tokens', 'l.unpricedTokens': 'Tokens without a price', 'l.allCounted': 'Everything is counted',
  'l.ofBusiest': 'Against the busiest day', 'l.ofDailyBudget': 'Of the daily budget', 'l.ofAllTokens': 'Of all tokens', 'l.currency': 'Currency',
  'l.turns': 'Messages', 'l.answeredShare': 'Answered by the assistant', 'l.handedOffShare': 'Share handed to a person', 'l.answeredTurns': 'Answered', 'l.handedOff': 'Handed to a person', 'l.asked': 'Asked back', 'l.refusedTurns': 'Refused', 'l.failedTurns': 'Failed', 'l.heldBack': 'Drafts held back', 'l.blocked': 'Attacks blocked', 'l.rightShare': 'Share right',
  'v.7': '7 days', 'v.30': '30 days', 'v.90': '90 days', 'v.day': 'today', 'v.month': 'this month', 'v.not_known': 'not known', 'v.other': 'other', 'v.web': 'web',
} as const;
