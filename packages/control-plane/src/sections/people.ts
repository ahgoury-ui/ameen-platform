/** What concerns the people a tenant serves: how they were answered, what they agreed to, what they ask for, how long things are kept. */
import type { JsonObject, LocalizedText } from '@ameen/kernel';
import { REQUEST_TYPES, type DataSubjectRequest, type RequestStatus, type RequestType } from '@ameen/trust';
import { actorOf, type ControlPlaneDeps } from '../deps.js';
import { NONE, PAGE, invalid } from '../input.js';
import { CONSENT_KIND, RETENTION_KIND, personDigest } from '../kinds.js';
import { routes, type Call, type Route } from '../route.js';
import { notFound } from './identity.js';

const REQUEST_STATUSES: readonly RequestStatus[] = ['open', 'in_progress', 'completed', 'rejected'];
const CONVERSATIONS = { what: 'conversations', clearWith: 'conversations.handle' } as const;
const HELD = { what: 'held-actions', clearWith: 'actions.confirm' } as const;
const REQUESTS_READ = { what: 'data-requests', clearWith: 'privacy.manage' } as const;

function conversationRoutes({ runtime, gateway }: ControlPlaneDeps): readonly Route[] {
  return routes('tenant', 'conversations', [
    {
      method: 'POST', path: '/conversations/search', permission: ['conversations.read'], writes: false, trial: true, personal: CONVERSATIONS, input: { sessionId: 'text?', before: 'text?', limit: 'integer?' }, summary: 'How messages were handled, newest first, of one conversation or of all. No text of a customer is kept once a message is answered.',
      run: async ({ scope, input }) => runtime.turns(scope, { limit: input.page().limit, ...(input.has('sessionId') ? { sessionId: input.text('sessionId') } : {}), ...(input.has('before') ? { before: input.text('before') } : {}) }),
    },
    { method: 'GET', path: '/held-actions', permission: ['actions.confirm', 'conversations.handle', 'audit.read'], writes: false, personal: HELD, input: PAGE, summary: 'Actions that wait for a second person.', run: async ({ scope, input }) => gateway.held.list(scope, input.page()) },
    { method: 'POST', path: '/held-actions/:id', permission: ['actions.confirm'], writes: true, personal: HELD, input: { accepted: 'flag' }, summary: 'Lets a held action run, or refuses it. Never by anyone the request counts as.', run: async ({ scope, params, input, by }) => ({ outcome: await gateway.held.answer(scope, params['id'] as string, { principal: by, accepted: input.flag('accepted') }) }) },
    { method: 'GET', path: '/unfinished-actions', permission: ['actions.settle', 'audit.read'], writes: false, personal: { what: 'unfinished-actions', clearWith: 'actions.settle' }, input: PAGE, summary: 'Changes in a tenant\'s system whose outcome nobody knows. They are never sent again.', run: async ({ scope, input }) => gateway.unfinished.list(scope, input.page()) },
    { method: 'POST', path: '/unfinished-actions/:id', permission: ['actions.settle'], writes: true, input: { carriedOut: 'flag', note: 'reason' }, summary: 'Records what staff found in the system itself. Nothing is sent to it.', run: async ({ scope, params, input, by }) => ({ outcome: await gateway.unfinished.settle(scope, params['id'] as string, { principal: by, carriedOut: input.flag('carriedOut'), note: input.text('note') }) }) },
  ]);
}

function consentRoutes(deps: ControlPlaneDeps): readonly Route[] {
  const { trust: { consent }, policy } = deps;
  return routes('tenant', 'consent', [
    { method: 'GET', path: '/consent', permission: ['config.read'], writes: false, input: PAGE, summary: 'The texts people are asked to agree to, with the one in force for each purpose.', run: async ({ scope, input }) => consent.versions(scope, input.page()) },
    { method: 'POST', path: '/consent/versions', permission: ['privacy.manage'], writes: true, input: { purpose: 'text', version: 'text', texts: 'json' }, summary: 'Writes a new text. It is not in force yet, and it never changes.', run: async ({ scope, input, by }) => ({ version: await consent.draftVersion(scope, { purpose: input.text('purpose'), version: input.text('version'), texts: input.json('texts') as unknown as LocalizedText, actor: actorOf(by) }) }) },
    {
      method: 'POST', path: '/consent/changes', permission: ['privacy.manage'], writes: true, input: { purpose: 'text', version: 'text', reason: 'reason' }, summary: 'Asks for a text to come into force. A second person decides, because everyone who agreed to the one before is asked again.',
      async run({ scope, input, by }) {
        const [purpose, version] = [input.text('purpose'), input.text('version')];
        const draft = await consent.getVersion(scope, purpose, version);
        if (!draft) throw notFound();
        const payload = { purpose, version, textHash: draft.textHash.value, replaces: (await consent.activeVersion(scope, purpose))?.version ?? null };
        return { change: await policy.approvals.submit(scope, { kind: CONSENT_KIND, payload, reason: input.text('reason'), maker: by }) };
      },
    },
    { method: 'POST', path: '/consent/lookup', permission: ['privacy.manage'], writes: false, personal: { what: 'consent', clearWith: 'privacy.manage' }, input: { subjectId: 'text' }, summary: 'What one person agreed to.', run: async ({ scope, input }) => ({ person: await personDigest(deps, scope, input.text('subjectId')), items: await consent.recordsOf(scope, input.text('subjectId')) }) },
  ]);
}

function requestRoutes({ trust: { requests } }: ControlPlaneDeps): readonly Route[] {
  const withClock = (request: DataSubjectRequest): object => ({ ...request, clock: requests.clock(request) });
  const id = ({ params }: Call): string => params['id'] as string;
  return routes('tenant', 'data-requests', [
    {
      method: 'GET', path: '/data-requests', permission: ['privacy.manage', 'audit.read'], writes: false, personal: REQUESTS_READ, input: { ...PAGE, status: 'text?' }, summary: 'What people asked about their data, soonest deadline first.',
      async run({ scope, input }) {
        const status = input.optionalText('status');
        if (status !== undefined && !(REQUEST_STATUSES as readonly string[]).includes(status)) throw invalid('there is no such status');
        const page = await requests.list(scope, { ...input.page(), ...(status === undefined ? {} : { status: status as RequestStatus }) });
        return { ...page, items: page.items.map(withClock) };
      },
    },
    {
      method: 'POST', path: '/data-requests', permission: ['privacy.manage'], writes: true, personal: REQUESTS_READ, input: { subjectId: 'text', type: 'text', channel: 'text' }, summary: 'Records a request. Its clock starts now.',
      async run({ scope, input, by }) {
        const type = input.text('type');
        if (!(REQUEST_TYPES as readonly string[]).includes(type)) throw invalid('there is no such type of request');
        return { request: withClock(await requests.open(scope, { subjectId: input.text('subjectId'), type: type as RequestType, channel: input.text('channel'), actor: actorOf(by) })) };
      },
    },
    { method: 'POST', path: '/data-requests/:id/assign', permission: ['privacy.manage'], writes: true, personal: REQUESTS_READ, input: { assignee: 'text' }, summary: 'Gives a request to a member of staff.', run: async (call) => ({ request: withClock(await requests.assign(call.scope, id(call), { assignee: call.input.text('assignee'), actor: actorOf(call.by) })) }) },
    { method: 'POST', path: '/data-requests/:id/note', permission: ['privacy.manage'], writes: true, personal: REQUESTS_READ, input: { text: 'text' }, summary: 'Adds a note.', run: async (call) => ({ request: withClock(await requests.note(call.scope, id(call), { text: call.input.text('text'), actor: actorOf(call.by) })) }) },
    { method: 'POST', path: '/data-requests/:id/fulfil', permission: ['privacy.manage'], writes: true, personal: REQUESTS_READ, input: { summary: 'text?' }, summary: 'Carries a request out. For access and portability the answer holds what is held about the person, once.', run: async (call) => requests.fulfil(call.scope, id(call), { actor: actorOf(call.by), ...(call.input.has('summary') ? { summary: call.input.text('summary') } : {}) }) },
    { method: 'POST', path: '/data-requests/:id/reject', permission: ['privacy.manage'], writes: true, personal: REQUESTS_READ, input: { reason: 'reason' }, summary: 'Refuses a request, with the reason.', run: async (call) => ({ request: withClock(await requests.reject(call.scope, id(call), { reason: call.input.text('reason'), actor: actorOf(call.by) })) }) },
  ]);
}

function retentionRoutes({ trust: { retention }, registry, policy }: ControlPlaneDeps): readonly Route[] {
  return routes('tenant', 'retention', [
    {
      method: 'GET', path: '/retention', permission: ['config.read'], writes: false, input: NONE, summary: 'How many days each kind of data is kept, and what the packs ask for.',
      run: async ({ scope }) => ({ schedule: (await retention.getSchedule(scope)) ?? null, targets: retention.targetNames(), packs: ((await registry.section<JsonObject>(scope, 'retention'))?.content ?? {})['rules'] ?? {} }),
    },
    {
      method: 'POST', path: '/retention/changes', permission: ['privacy.manage'], writes: true, input: { rules: 'json', reason: 'reason' }, summary: 'Asks for another schedule. A second person decides, because what is removed does not come back.',
      run: async ({ scope, input, by }) => ({ change: await policy.approvals.submit(scope, { kind: RETENTION_KIND, payload: { rules: input.json('rules'), replaces: (await retention.getSchedule(scope))?.version ?? 0 }, reason: input.text('reason'), maker: by }) }),
    },
  ]);
}

export const peopleRoutes = (deps: ControlPlaneDeps): readonly Route[] => [...conversationRoutes(deps), ...consentRoutes(deps), ...requestRoutes(deps), ...retentionRoutes(deps)];
