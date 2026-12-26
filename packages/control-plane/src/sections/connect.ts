/** The wizard that connects a tenant's own system: drafts, what describes the system, trials, and the two requests for a second person. */
import { currentTenant, type JsonObject } from '@ameen/kernel';
import type { Connecting } from '../connect/service.js';
import type { SandboxTurn } from '../connect/sandbox.js';
import { NONE, invalid } from '../input.js';
import { routes, type Call, type Route } from '../route.js';

const MAX_TURNS = 20;
const VERSION = { version: 'integer' } as const;

/** What somebody wrote or pressed in the sandbox, from the start of the conversation. */
function turnsOf(talk: JsonObject): readonly SandboxTurn[] {
  const { turns } = talk;
  if (Object.keys(talk).join() !== 'turns' || !Array.isArray(turns) || turns.length === 0 || turns.length > MAX_TURNS) throw invalid(`a conversation has 1 to ${MAX_TURNS} turns`);
  return (turns as readonly unknown[]).map((turn) => {
    const [key, value] = typeof turn === 'object' && turn !== null && Object.keys(turn).length === 1 ? (Object.entries(turn)[0] as [string, unknown]) : ['', undefined];
    if (key === 'text' && typeof value === 'string' && value.trim() !== '' && value.length <= 1000) return { text: value };
    if (key === 'confirm' && typeof value === 'boolean') return { confirm: value };
    throw invalid('a turn is a text or a yes or no');
  });
}

export function connectRoutes(connecting: Connecting): readonly Route[] {
  const { drafts } = connecting;
  const idOf = ({ params }: Call): string => params['id'] as string;
  return routes('tenant', 'connect', [
    { method: 'GET', path: '/connect/drafts', permission: ['config.read'], writes: false, input: NONE, summary: 'The systems somebody is connecting, and the packs of this tenant to connect them to.', run: async ({ scope }) => ({ items: await drafts.list(scope), packs: connecting.packs() }) },
    { method: 'POST', path: '/connect/drafts', permission: ['config.propose'], writes: true, input: { title: 'text', pack: 'text' }, summary: 'Begins to connect a system. Nothing changes for customers.', run: async (call) => connecting.look(call.scope, await drafts.create(call.scope, call.by, call.input.text('title').slice(0, 120), connecting.packOf(call.input.text('pack')))) },
    { method: 'GET', path: '/connect/drafts/:id', permission: ['config.read'], writes: false, input: NONE, summary: 'One draft, with what is still to be settled in it.', run: async (call) => ({ ...(await connecting.look(call.scope, await drafts.get(call.scope, idOf(call)))), packs: connecting.packs() }) },
    { method: 'PUT', path: '/connect/drafts/:id', permission: ['config.propose'], writes: true, input: { ...VERSION, content: 'json' }, summary: 'Replaces what a person decides in a draft, over the version they saw.', run: async (call) => connecting.look(call.scope, await drafts.save(call.scope, call.by, idOf(call), call.input.integer('version'), call.input.json('content'))) },
    { method: 'POST', path: '/connect/drafts/:id/remove', permission: ['config.propose'], writes: true, input: VERSION, summary: 'Removes a draft. What was put in force from it stays.', run: async (call) => (await drafts.remove(call.scope, call.by, idOf(call), call.input.integer('version')), { removed: true }) },
    {
      method: 'POST', path: '/connect/drafts/:id/source', permission: ['config.propose'], writes: true, large: true, input: { ...VERSION, document: 'document?', url: 'text?', tools: 'flag?' }, summary: 'Reads what describes the system: an OpenAPI 3 document in JSON, pasted or by its address, or the tools of the tool server the draft names.',
      async run(call) {
        const { scope, by, input } = call;
        const [document, url, tools] = [input.optionalText('document'), input.optionalText('url'), input.flag('tools')];
        if ([document !== undefined, url !== undefined, tools].filter(Boolean).length !== 1) throw invalid('give a document, an address or tools, and one of them only');
        const { draft: { pack } } = await drafts.get(scope, idOf(call));
        return connecting.look(scope, await drafts.read(scope, by, idOf(call), input.integer('version'), document !== undefined ? { document } : url !== undefined ? { url } : 'tools', connecting.packOf(pack)));
      },
    },
    { method: 'POST', path: '/connect/drafts/:id/connection', permission: ['config.propose'], writes: true, input: { ...VERSION, reason: 'reason' }, summary: 'Asks for the connection of a draft alone, so that its reads can be tried and a credential be used. No agent can use it yet.', run: async (call) => ({ change: await connecting.askConnection(call.scope, call.by, idOf(call), call.input.integer('version'), call.input.text('reason')) }) },
    {
      method: 'POST', path: '/connect/drafts/:id/preview', permission: ['config.propose'], writes: true, personal: { what: 'connected-system', clearWith: 'conversations.handle' }, input: { operation: 'text', arguments: 'json', subjectId: 'text?', real: 'flag?' }, summary: 'What a customer would get from one read of a draft: with made-up values, or, on an approved connection, from the system itself.',
      async run({ scope, by, params, input }) {
        const customerId = input.optionalText('subjectId');
        return connecting.preview(scope, by, params['id'] as string, { operation: input.text('operation'), args: input.json('arguments'), real: input.flag('real'), ...(customerId === undefined ? {} : { customerId }) });
      },
    },
    {
      method: 'POST', path: '/connect/drafts/:id/sandbox', permission: ['config.propose'], writes: true, input: { talk: 'json', locale: 'text?', anonymous: 'flag?' }, summary: 'A conversation with the assistant as the draft would make it, in a sandbox: with made-up answers, and without a change anywhere.',
      run: async (call) => ({ sandbox: true, replies: await connecting.chat(call.scope, idOf(call), { turns: turnsOf(call.input.json('talk')), locale: call.input.optionalText('locale') ?? currentTenant().defaultLocale, signedIn: !call.input.flag('anonymous') }) }),
    },
    { method: 'POST', path: '/connect/drafts/:id/changes', permission: ['config.propose'], writes: true, input: { ...VERSION, reason: 'reason' }, summary: 'Asks for a finished draft to be put in force as one change. Whoever asks and whoever approves must each hold what every part of it needs.', run: async (call) => ({ change: await connecting.submit(call.scope, call.by, idOf(call), call.input.integer('version'), call.input.text('reason')) }) },
  ]);
}
