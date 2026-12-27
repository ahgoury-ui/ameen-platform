/** A tenant's knowledge: its sources with their state and age, a question to try, and the approved answers. */
import { ENOUGH, forDocuments, placesOf } from '@ameen/agent-runtime';
import { ErrorCodes, currentTenant, isPlatformError, type JsonObject, type TenantScope } from '@ameen/kernel';
import { fileBytesOf, isExpired, type SourceRecord, type Version } from '@ameen/knowledge';
import { actorOf, type ControlPlaneDeps } from '../deps.js';
import { NONE, invalid } from '../input.js';
import { ANSWER_KIND, SOURCE_KIND, assertNoTool, sourcePayload } from '../knowledge/kinds.js';
import { pictureHandlers, versionOf } from '../knowledge/pictures.js';
import { routes, type Call, type Route } from '../route.js';

const REASON = { reason: 'reason' } as const;

/** What a source is at this moment, in one word. */
function stateOf({ state, active, waiting, wanted, attempt }: SourceRecord, now: number): string {
  if (state === 'withdrawn') return 'withdrawn';
  if (active) return isExpired(active.terms.expiresAt, now) ? 'expired' : 'in_use';
  if (waiting) return 'waits_for_approval';
  return wanted && attempt?.outcome === 'failed' ? 'failed' : 'being_read';
}

const shown = (version: Version | null): object | null => version && (({ addedBy, ...rest }) => ({ ...rest, addedBy: addedBy.id }))(version);

function viewOf(record: SourceRecord, now: number): object {
  const { id, active, waiting, wanted, attempt, embedded, embedding, changedAt } = record;
  const terms = active?.terms ?? waiting?.terms ?? wanted?.terms;
  const origin = terms?.origin;
  return {
    id, state: stateOf(record, now), inUse: record.state !== 'withdrawn' && active !== null, changedAt, title: terms?.title ?? id, locale: terms?.locale ?? null, labels: terms?.labels ?? [], expiresAt: terms?.expiresAt ?? null, address: origin?.kind === 'url' ? origin.url : null, refreshHours: origin?.kind === 'url' ? origin.refreshHours : null,
    checkedAt: active?.checkedAt ?? null, lastTry: attempt?.outcome ?? null, lastTryAt: attempt?.at ?? null, problem: attempt?.reason ?? (active && embedded?.version !== active.id ? (embedding?.reason ?? null) : null),
    byMeaning: active !== null && embedded?.version === active.id, active: shown(active), waiting: shown(waiting), waits: waiting !== null, pagesToRead: wanted?.file?.pages.length ?? 0, figuresOpen: waiting?.scanned?.open ?? 0,
  };
}

/** What the assistant would do with this text instead of looking into the documents. */
async function insteadOf({ registry }: ControlPlaneDeps, scope: TenantScope, text: string): Promise<{ readonly instead: 'action' | 'no_question' | null; readonly action: string | null }> {
  try {
    const [place] = await placesOf(registry, scope, [text]);
    if (place?.action !== undefined) return { instead: 'action', action: place.action };
  } catch (error) {
    // A tenant without packs has no actions.
    if (!isPlatformError(error) || error.code !== ErrorCodes.UNAVAILABLE) throw error;
  }
  return { instead: forDocuments(text) ? null : 'no_question', action: null };
}

const idOf = ({ params }: Call): string => params['id'] as string;

function handlersOf(deps: ControlPlaneDeps) {
  const { knowledge, policy, clock } = deps;
  const { library, answers } = knowledge;
  const pictures = pictureHandlers(deps);
  const submit = async ({ scope, input, by }: Call, kind: string, payload: JsonObject): Promise<object> => ({ change: await policy.approvals.submit(scope, { kind, payload, reason: input.text('reason'), maker: by }) });
  const one = async (scope: TenantScope, id: string): Promise<object> => ({ source: viewOf((await library.parts.shelf.need(scope, id)).record, clock.now()) });

  async function add({ scope, by, input }: Call): Promise<object> {
    const [url, text, bytes, name] = [input.optionalText('url'), input.optionalText('content'), input.bytes('data'), input.optionalText('name')];
    const content = text ?? bytes;
    if ([url, text, bytes].filter((one) => one !== undefined).length !== 1 || (content === undefined) !== (name === undefined)) throw invalid('give a file with its name, or an address, and one of them only');
    const origin = url === undefined ? { kind: 'file', name: name as string } : { kind: 'url', url, refreshHours: input.optionalInteger('refreshHours') || null };
    const terms = { title: input.text('title'), locale: input.optionalText('locale') ?? currentTenant().defaultLocale, labels: input.texts('labels') ?? [], expiresAt: input.optionalText('expiresAt') ?? null, origin };
    const id = input.text('source');
    await library.add(scope, { id, terms, replace: input.flag('replace'), by: actorOf(by), ...(content === undefined ? {} : { content }) });
    return one(scope, id);
  }

  async function text({ scope, params, input }: Call): Promise<object> {
    const { record } = await library.parts.shelf.need(scope, params['id'] as string);
    const version = versionOf(record, input.optionalText('version'));
    const passages = version ? ((await library.parts.shelf.read(scope, params['id'] as string, version.id))?.passages ?? []) : [];
    // All of it, for whoever approves it: a source is limited in size.
    return { items: passages.map(({ heading, text: said, place = null, certainty = null }, index) => ({ number: index + 1, heading, text: said, place, certainty })), source: record.id, version: version?.id ?? null, inUse: version !== null && version?.id === record.active?.id, hiddenParts: version?.hiddenParts ?? 0, unreadStyles: version?.unreadStyles ?? 0, pictures: version?.pictures ?? 0, scanned: version?.scanned ? await pictures.scannedOf(scope, record.id, version) : null };
  }

  async function search({ scope, input }: Call): Promise<object> {
    const question = { text: input.text('text'), locale: input.optionalText('locale') ?? currentTenant().defaultLocale, accessLabels: input.texts('labels') ?? [] };
    const [approved, passages] = [await knowledge.approvedAnswer(scope, question), await knowledge.retrieve(scope, { ...question, topK: 5 })];
    return {
      // An approved answer goes before everything else.
      ...(approved ? { instead: null, action: null } : await insteadOf(deps, scope, question.text)),
      approved: approved ? { answer: approved.id, text: approved.text } : null,
      items: passages.map(({ text: said, heading = '', score, citation }, index) => ({ number: index + 1, score: Math.round(score * 100) / 100, enough: score >= ENOUGH, title: citation.title ?? '', source: citation.sourceId, heading, text: said, place: citation.place ?? null, certainty: citation.pictureCertainty ?? null, address: citation.uri ?? null, checkedAt: citation.retrievedAt ?? null })),
    };
  }

  async function listAnswers({ scope }: Call): Promise<object> {
    const states = await answers.states(scope);
    return { items: (await answers.all(scope)).map(({ record: { sources, ...record } }) => ({ ...record, state: states.get(record.id) ?? 'given', sources: sources.map(({ id }) => id) })) };
  }

  async function proposeAnswer(call: Call): Promise<object> {
    const { scope, input } = call;
    const payload = await answers.proposal(scope, input.text('answer'), { locale: input.optionalText('locale') ?? currentTenant().defaultLocale, questions: input.texts('questions') ?? [], text: input.text('text'), labels: input.texts('labels') ?? [], expiresAt: input.optionalText('expiresAt') ?? null, sources: input.texts('sources') ?? [] });
    await assertNoTool(deps, scope, payload.value.questions);
    return submit(call, ANSWER_KIND, JSON.parse(JSON.stringify(payload)) as JsonObject);
  }

  return { submit, one, add, text, search, listAnswers, proposeAnswer, pictures };
}

export function knowledgeRoutes(deps: ControlPlaneDeps): readonly Route[] {
  const { knowledge: { library, answers, limits }, clock } = deps;
  const { submit, one, add, text, search, listAnswers, proposeAnswer, pictures } = handlersOf(deps);
  return routes('tenant', 'knowledge', [
    {
      method: 'GET', path: '/knowledge/sources', permission: ['config.read'], writes: false, input: NONE, summary: 'The sources of this tenant with their state, their age and what went wrong last.',
      async run({ scope }) {
        const records = [...(await library.parts.shelf.all(scope))].sort((a, b) => (a.id < b.id ? -1 : 1));
        const held = records.flatMap(({ active, waiting }) => [active, waiting]).reduce((sum, version) => sum + (version?.characters ?? 0), 0);
        const { addresses } = library.parts;
        const pictures = library.scans !== undefined;
        return { items: records.map((record) => ({ ...viewOf(record, clock.now()), addresses, pictures })), addresses, pictures, usage: { sources: records.filter(({ state }) => state !== 'withdrawn').length, maxSources: limits.maxSources, characters: held, maxCharacters: limits.maxTenantCharacters, fileBytes: fileBytesOf(records), maxFileBytes: limits.maxTenantFileBytes } };
      },
    },
    {
      method: 'POST', path: '/knowledge/sources', permission: ['knowledge.manage'], writes: true, large: true, summary: 'Adds a file or an address, or the next version of one. A file that is text comes as `content`, a PDF, Word, Excel or PowerPoint file as `data`, and so does a PNG or JPEG picture where the operator has pictures read. Its text is used in no answer before a second person approved it.', run: add,
      input: { source: 'text', title: 'text', locale: 'text?', labels: 'texts?', expiresAt: 'text?', name: 'text?', content: 'document?', data: 'bytes?', url: 'text?', refreshHours: 'integer?', replace: 'flag?' },
    },
    { method: 'GET', path: '/knowledge/sources/:id', permission: ['config.read'], writes: false, input: NONE, summary: 'One source.', run: async (call) => one(call.scope, idOf(call)) },
    { method: 'GET', path: '/knowledge/sources/:id/text', permission: ['config.read'], writes: false, input: { version: 'text?' }, summary: 'The text that was read, as answers would quote it: of the version that waits, or of the one in use.', run: text },
    { method: 'GET', path: '/knowledge/sources/:id/page', permission: ['config.read'], writes: false, input: { version: 'text?', page: 'integer' }, summary: 'A page that was read as a picture, as a PNG in Base64: small and in few shades, to compare the text with.', run: pictures.page },
    { method: 'GET', path: '/knowledge/sources/:id/original', permission: ['knowledge.manage', 'config.approve'], writes: false, input: { version: 'text?' }, summary: 'The file pictures were read from, as it was given, in Base64.', run: pictures.original },
    { method: 'POST', path: '/knowledge/sources/:id/figures', permission: ['knowledge.manage'], writes: true, input: { version: 'text', right: 'json?', wrong: 'json?' }, summary: 'Says which figures stand in the picture as they were read, and which do not: each by its number with its text. A wrong one is taken out of the text. While one is open, nobody can ask for the text to be used.', run: async (call) => (await pictures.compare(call), one(call.scope, idOf(call))) },
    { method: 'POST', path: '/knowledge/sources/:id/changes', permission: ['knowledge.manage'], writes: true, input: REASON, summary: 'Asks for the text that waits to be used in answers.', run: async (call) => submit(call, SOURCE_KIND, await sourcePayload(deps, call.scope, idOf(call))) },
    { method: 'POST', path: '/knowledge/sources/:id/refresh', permission: ['knowledge.manage'], writes: true, input: NONE, summary: 'Has the address of a source read again.', run: async (call) => (await library.askAgain(call.scope, idOf(call), actorOf(call.by)), one(call.scope, idOf(call))) },
    { method: 'POST', path: '/knowledge/sources/:id/withdraw', permission: ['knowledge.manage'], writes: true, input: REASON, summary: 'Takes a source out of every answer, at once, with the approved answers that rest on it. One person may.', run: async (call) => (await library.withdraw(call.scope, idOf(call), { by: actorOf(call.by), reason: call.input.text('reason') }), one(call.scope, idOf(call))) },
    { method: 'POST', path: '/knowledge/search', permission: ['config.read'], writes: false, input: { text: 'text', locale: 'text?', labels: 'texts?' }, summary: 'What a caller with these labels would be answered from: the approved answer and the passages with their scores, and whether the assistant would do something else with this text.', run: search },
    { method: 'GET', path: '/knowledge/answers', permission: ['config.read'], writes: false, input: NONE, summary: 'The approved answers, and whether each is given now.', run: listAnswers },
    {
      method: 'POST', path: '/knowledge/answers/changes', permission: ['knowledge.manage'], writes: true, summary: 'Asks for an answer to be given to exactly these questions. A second person decides.', run: proposeAnswer,
      input: { answer: 'text', locale: 'text?', questions: 'texts?', text: 'text', labels: 'texts?', expiresAt: 'text?', sources: 'texts?', ...REASON },
    },
    { method: 'POST', path: '/knowledge/answers/:id/withdraw', permission: ['knowledge.manage'], writes: true, input: REASON, summary: 'Stops an approved answer at once. One person may.', run: async ({ scope, params, input, by }) => (await answers.withdraw(scope, params['id'] as string, { by: actorOf(by), reason: input.text('reason') }), { withdrawn: true }) },
  ]);
}
