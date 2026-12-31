/**
 * Requests that wait for a person: the queues and the change that names them, the list, and what
 * the person who has a case does in it. What a customer wrote is clear for that person only.
 * Decision 0123.
 */
import { KEEPS } from '@ameen/agent-runtime';
import type { JsonObject } from '@ameen/kernel';
import type { ControlPlaneDeps } from '../deps.js';
import { NONE, PAGE } from '../input.js';
import { HANDOFF_KIND } from '../kinds.js';
import { routes, type Call, type Route } from '../route.js';

const id = ({ params }: Call): string => params['id'] as string;
const READ = ['conversations.read', 'conversations.handle', 'audit.read'] as const;
const ACT = { permission: ['conversations.handle'] as const, writes: true };

function settingRoutes({ runtime: { handoff }, policy: { approvals } }: ControlPlaneDeps): readonly Route[] {
  const ask = async ({ scope, input, by }: Call, settings: JsonObject | null): Promise<object> =>
    ({ change: await approvals.submit(scope, { kind: HANDOFF_KIND, payload: { settings, replaces: input.integer('version'), keeps: settings === null ? null : { ...KEEPS } }, reason: input.text('reason'), maker: by }) });
  return routes('tenant', 'cases', [
    { method: 'GET', path: '/handoff', permission: ['conversations.read', 'conversations.handle', 'tenant.manage', 'privacy.manage', 'audit.read'], writes: false, input: NONE, summary: 'The queues in which people answer customers, and what is kept with them.', run: async ({ scope }) => ({ ...(await handoff.get(scope)), keeps: KEEPS }) },
    {
      method: 'POST', path: '/handoff/changes', permission: ['tenant.manage'], writes: true, input: { settings: 'json', version: 'integer', reason: 'reason' }, summary: 'Asks for queues in which people answer. With them, text of conversations is kept; the change says which and for how long, and whoever is responsible for privacy decides.',
      run: (call) => ask(call, handoff.check(call.scope, call.input.json('settings')) as unknown as JsonObject),
    },
    { method: 'POST', path: '/handoff/off', permission: ['tenant.manage'], writes: true, input: { version: 'integer', reason: 'reason' }, summary: 'Asks for there to be no queues any more. No new request comes to a person; those that are open go on to their end.', run: (call) => ask(call, null) },
  ]);
}

export function caseRoutes(deps: ControlPlaneDeps): readonly Route[] {
  const { runtime: { desk } } = deps;
  const acted = (run: (call: Call) => Promise<void>) => async (call: Call): Promise<object> => (await run(call), { done: true });
  /** The same for an act a note goes with. It is done also when the request has no place for the note, and then says so. */
  const left = (run: (call: Call) => Promise<{ readonly noteKept: boolean }>) => async (call: Call): Promise<object> => ({ done: true, ...((await run(call)).noteKept ? {} : { noteKept: false }) });
  const note = (call: Call): { readonly note?: string } => (call.input.has('note') ? { note: call.input.text('note') } : {});
  return [...settingRoutes(deps), ...routes('tenant', 'cases', [
    {
      method: 'GET', path: '/cases', permission: READ, writes: false, input: { ...PAGE, state: 'text?', queue: 'text?' }, summary: 'Requests that wait for a person, the longest waiting first; or those that somebody has (`taken`), or that ended (`closed`), the newest first. No customer is named.',
      run: async ({ scope, input, by }) => desk.list(scope, { principal: by, ...input.page(), ...(input.has('state') ? { state: input.text('state') } : {}), ...(input.has('queue') ? { queue: input.text('queue') } : {}) }),
    },
    {
      method: 'GET', path: '/cases/:id', permission: READ, writes: false, personal: { what: 'cases', clearWith: 'conversations.handle', ifYours: true }, input: { seen: 'integer?' }, summary: 'One request with what was said. Clear for who has it, masked for everybody else. With `seen`, the last sequence that was shown, only whether anything happened since.',
      async run(call) {
        const found = await desk.get(call.scope, id(call), { principal: call.by });
        return call.input.has('seen') && call.input.integer('seen') === found.sequence ? { id: found.id, sequence: found.sequence, yours: found.yours, unchanged: true } : found;
      },
    },
    { method: 'POST', path: '/cases/:id/take', ...ACT, input: NONE, summary: 'Takes a request that waits. From then on the assistant is silent. Nobody takes their own.', run: acted((call) => desk.take(call.scope, id(call), { principal: call.by })) },
    { method: 'POST', path: '/cases/:id/still', ...ACT, input: NONE, summary: 'Says that whoever has the request is still on it.', run: acted((call) => desk.still(call.scope, id(call), { principal: call.by })) },
    { method: 'POST', path: '/cases/:id/note', ...ACT, input: { text: 'text' }, summary: 'Notes something for colleagues. The customer is given it when they ask for their data.', run: acted((call) => desk.note(call.scope, id(call), { principal: call.by, text: call.input.text('text') })) },
    {
      method: 'POST', path: '/cases/:id/message', ...ACT, input: { text: 'text', key: 'text', belongs: 'flag?', suggestion: 'text?' }, summary: 'Writes to the customer. Refused with a card number or a secret in it. Held once when it has personal data that is not known from the request, until `belongs` says that it belongs there. `suggestion` names the one it was made from.',
      run: (call) => desk.send(call.scope, id(call), { principal: call.by, text: call.input.text('text'), key: call.input.text('key'), belongs: call.input.flag('belongs'), ...(call.input.has('suggestion') ? { suggestion: call.input.text('suggestion') } : {}) }),
    },
    { method: 'POST', path: '/cases/:id/suggestions', ...ACT, input: NONE, summary: 'What may be sent as an answer to the last message: an approved answer and passages of documents that everybody may read, each with its source. Nothing is sent by it.', run: async (call) => ({ items: await desk.suggest(call.scope, id(call), { principal: call.by }) }) },
    { method: 'POST', path: '/cases/:id/put-back', ...ACT, input: { queue: 'text?', note: 'text?' }, summary: 'Puts a request back into its queue, or into another, at the place it had. `noteKept` is false when it had no place for the note.', run: left((call) => desk.putBack(call.scope, id(call), { principal: call.by, ...(call.input.has('queue') ? { queue: call.input.text('queue') } : {}), ...note(call) })) },
    { method: 'POST', path: '/cases/:id/end', ...ACT, input: { as: 'text', note: 'text?' }, summary: 'Ends a request as `solved`, or gives it back to the assistant with `to_assistant`. `noteKept` is false when it had no place for the note.', run: left((call) => desk.end(call.scope, id(call), { principal: call.by, as: call.input.text('as') as 'solved', ...note(call) })) },
  ])];
}
