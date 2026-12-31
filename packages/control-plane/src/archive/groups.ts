/**
 * Every group of things the store can hold of a tenant, and whether it goes into the tenant's
 * archive. What stays behind says why, in the archive itself. A group that is not listed here is
 * named in the archive as unknown, and a test fails: nothing is left out in silence.
 */

/** Goes along whole. A name that ends in `.*` stands for all that begin with it. */
const TAKEN: readonly string[] = [
  'actions.bindings', 'actions.bindings.drafts', 'actions.connectors', 'actions.connectors.drafts', 'actions.requests', 'actions.unfinished',
  'connect.drafts', 'control.figures', 'control.imports', 'control.metering', 'evidence.packs',
  'identity.agents', 'identity.api-key-use', 'identity.assignments', 'identity.exchanges', 'identity.hosts', 'identity.issuers', 'identity.issuer-slots', 'identity.settings',
  'knowledge.answers', 'knowledge.sources', 'model.budget', 'model.settings', 'model.usage',
  'packs.overlays', 'packs.overlays.drafts', 'policy.active', 'policy.break-glass', 'policy.changes', 'policy.facts', 'policy.rule-sets',
  'runtime.cases', 'runtime.handoff', 'runtime.runs', 'runtime.switches', 'server.calls.settings', 'server.security_export', 'server.settings', 'server.voice', 'server.whatsapp',
  'trust.consent.active', 'trust.consent.records', 'trust.consent.versions', 'trust.requests',
];

const KEYS = 'It could be used to act for somebody, and is worth nothing outside this platform.';
const SHORT = 'It is gone within a day, and it holds what a customer needs to say yes to an action.';
const INDEX = 'It only finds other things that are here, and names people by a digest.';
const LINE = 'It holds what somebody writes from a telephone, or their number, for the days in which it is needed to answer them. What was said and done is in the turns, the cases and the ledger.';
const CALL = 'It holds what a call needs to go on, for as long as it lasts. What was said and done is in the turns, the cases and the ledger.';
const PASSING = 'Work or a count of the moment, which ends by itself.';
const AGAIN = 'It is made again from what is here.';
const LEFT: Readonly<Record<string, string>> = {
  'identity.api-keys': 'Digests of keys. Keys are issued again elsewhere, and a digest invites whoever has it to look for the key.',
  'server.sessions': KEYS, 'server.sessions.ended': KEYS, 'runtime.turns': KEYS,
  'runtime.sessions': SHORT, 'runtime.results': SHORT, 'actions.pending': SHORT,
  'actions.persons': INDEX, 'runtime.open_cases': INDEX, 'runtime.person_cases': INDEX, 'runtime.person_open_runs': INDEX, 'runtime.person_runs': INDEX, 'runtime.person_sessions': INDEX, 'runtime.person_turns': INDEX, 'server.person_sessions': INDEX, 'trust.receipts': INDEX,
  'connect.trials': PASSING, 'knowledge': PASSING, 'knowledge.indexing': PASSING, 'knowledge.reading': PASSING, 'policy.effects': PASSING, 'policy.velocity': PASSING, 'runtime.purge': PASSING, 'runtime.resume': PASSING, 'server.rate': PASSING, 'trust.erasures': PASSING, 'trust.purge': PASSING,
  'connect.plans': 'Changes that wait for a decision, in full. What was decided is in policy.changes.',
  'control.bundles': 'Files that were handed in and wait for a decision. What is in force is here.',
  'knowledge.vectors.*': AGAIN, 'model.cache': AGAIN,
  'server.calls': CALL, 'server.calls.codes': KEYS, 'server.calls.linked': INDEX,
  'server.whatsapp.people': LINE, 'server.whatsapp.inbox': LINE, 'server.whatsapp.signins': KEYS, 'server.whatsapp.numbers': INDEX, 'server.whatsapp.linked': INDEX,
  'server.whatsapp.lines': PASSING, 'server.whatsapp.seen': PASSING, 'server.whatsapp.busy': PASSING, 'server.whatsapp.sent': PASSING,
  'trust.state': 'How far the platform has checked its own ledger.',
};
/** These have a place of their own in the archive. */
export const APART: Readonly<Record<string, string>> = { 'trust.ledger': 'ledger', 'runtime.turn.*': 'turns', 'runtime.case.*': 'cases' };

export type Fate = { readonly to: 'data' } | { readonly to: 'apart' } | { readonly to: 'left'; readonly why: string } | { readonly to: 'unknown' };

const fits = (pattern: string, name: string): boolean => (pattern.endsWith('.*') ? name.startsWith(pattern.slice(0, -1)) : name === pattern);

export function fateOf(name: string): Fate {
  if (TAKEN.includes(name)) return { to: 'data' };
  if (Object.keys(APART).some((pattern) => fits(pattern, name))) return { to: 'apart' };
  const left = Object.entries(LEFT).find(([pattern]) => fits(pattern, name));
  return left ? { to: 'left', why: left[1] } : { to: 'unknown' };
}
