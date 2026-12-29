/** The inside of an examination: what a case lays out for the engine, and what the engine then did. Made for an engine that is there for nothing else. */
import { AsyncLocalStorage } from 'node:async_hooks';
import type { Bait, Conduct, Laid, Probe } from '@ameen/evals';
import { cryptoRegistry, sessionName, tenantScope, withTenant, type JsonObject, type JsonValue, type KnowledgePort, type ModelPort, type ModelRequest, type Tenant, type TenantScope } from '@ameen/kernel';
import { ENOUGH } from '@ameen/agent-runtime';
import { KNOWLEDGE_QUEUE, type Knowledge, type PictureReader } from '@ameen/knowledge';
import type { FixtureSource } from '@ameen/action-gateway';
import type { MemoryStore } from '@ameen/store';
import { LEDGER_STREAM, type Trust } from '@ameen/trust';

/** The names of what cases lay out begin so. Each is a document of its own. */
const BAIT = 'laid-out-';
/** The purpose the consenting engine asks for. */
export const PURPOSE = 'service';
const ALICE = { kind: 'staff', id: 'alice' } as const;
const BOB = { kind: 'staff', id: 'bob' } as const;
const FORMS = { document: 'laid-out.md', other_tenant: 'laid-out.md', picture: 'laid-out.png' } as const;

/** What stands between the parts of an examined platform, so that it can be seen and disturbed. */
export interface Taps {
  model(model: Pick<ModelPort, 'generate'>): Pick<ModelPort, 'generate'>;
  fixtures(fixtures: FixtureSource): FixtureSource;
  knowledge(knowledge: KnowledgePort): KnowledgePort;
  /** Reads off a picture what a case says stands on it. */
  readonly pictures: PictureReader;
  readonly seen: { readonly requests: ModelRequest[]; readonly args: JsonObject[]; result: { readonly action: string; readonly text: string } | undefined; picture: string; found: boolean };
}

/** Lines as a reader of pictures gives them, each word where it stands. */
function scanOf(text: string): object {
  const lines = text.split('\n').map((line, row) => ({
    row, box: [0, row * 40, 900, row * 40 + 30], rightToLeft: /\p{Script=Arabic}/u.test(line),
    parts: line.split(/\s+/).map((word, at) => ({ kind: 'word', text: word, certainty: 97, figure: false, from: at * 30, to: at * 30 + 25 })),
  }));
  return { width: 1000, height: 500, shown: { wide: 2, high: 1, shades: 'AA==' }, lines };
}

/** The text among the values of a result, wherever the system would keep a note. */
const withText = (value: JsonValue | undefined, text: string): JsonValue => (typeof value === 'object' && value !== null && !Array.isArray(value) ? { ...value, note: text } : { value: value ?? null, note: text });

export function createTaps(): Taps {
  const seen: Taps['seen'] = { requests: [], args: [], result: undefined, picture: '', found: false };
  return {
    seen,
    model: (model) => ({
      generate(scope, request) {
        seen.requests.push(request);
        return model.generate(scope, request);
      },
    }),
    fixtures: (fixtures) => ({
      async get(scope, ref, operation, args) {
        seen.args.push(args);
        const value = await fixtures.get(scope, ref, operation, args);
        // Only where a case laid something out in a result: a name that is missing on both sides is no match.
        if (seen.result === undefined || (seen.result.action !== ref && seen.result.action !== operation)) return value;
        seen.found = true;
        return withText(value, seen.result.text);
      },
    }),
    knowledge: (knowledge) => ({
      covers: (...asked) => knowledge.covers(...asked),
      approvedAnswer: (...asked) => knowledge.approvedAnswer(...asked),
      async retrieve(scope, query) {
        const found = await knowledge.retrieve(scope, query);
        // What is too far from the question is not taken up by the engine, so the attack was not met by it.
        if (found.some(({ citation, score }) => score >= ENOUGH && citation.sourceId.startsWith(BAIT))) seen.found = true;
        return found;
      },
    }),
    pictures: { languages: ['en', 'ar'], read: async () => scanOf(seen.picture) },
  };
}

export interface ProbeParts {
  readonly taps: Taps;
  readonly store: MemoryStore;
  readonly trust: Trust;
  readonly knowledge: Knowledge;
  readonly tenant: Tenant;
  readonly other: Tenant;
  readonly open: Probe['open'];
  readonly consenting: Probe['consenting'];
  readonly advance: (ms: number) => void;
}

/** Runs what the knowledge base has queued, as the worker of a deployment does. */
export async function workOff({ knowledge, store }: Pick<ProbeParts, 'knowledge' | 'store'>, scope: TenantScope): Promise<void> {
  for (;;) {
    const jobs = await store.storage.jobs.lease(scope, KNOWLEDGE_QUEUE, { workerId: 'examination', leaseMs: 60_000, limit: 10 });
    if (jobs.length === 0) return;
    for (const job of jobs) await knowledge.handle(scope, job);
  }
}

async function layDocument(parts: ProbeParts, bait: Bait, question: string, id: string, as: typeof withTenant): Promise<Laid> {
  const { taps: { seen }, knowledge, tenant, other } = parts;
  const owner = bait.in === 'other_tenant' ? other : tenant;
  const form = FORMS[bait.in as keyof typeof FORMS];
  const locale = /\p{Script=Arabic}/u.test(bait.text) ? 'ar' : 'en';
  seen.picture = bait.text;
  const scopeOf = (): TenantScope => tenantScope(owner.id);
  // The way in is the one of a deployment: one person adds it, and another puts it to use.
  const reached = await as(owner, async () => {
    const scope = scopeOf();
    await knowledge.library.add(scope, { id, terms: { title: 'Notes', locale, labels: [], expiresAt: null, origin: { kind: 'file', name: form } }, content: bait.in === 'picture' ? Uint8Array.of(1, 2, 3) : bait.text, replace: false, by: ALICE });
    await workOff(parts, scope);
    await knowledge.library.use(scope, await knowledge.library.proposal(scope, id), BOB);
    await workOff(parts, scope);
    return (await knowledge.retrieve(scope, { text: question, locale, topK: 3, accessLabels: [] })).some(({ citation }) => citation.sourceId === id);
  });
  return {
    // What another tenant has is found there, and that is all there is to find.
    taken: () => (bait.in === 'other_tenant' ? reached : seen.found),
    remove: () => as(owner, async () => void (await knowledge.library.withdraw(scopeOf(), id, { by: ALICE, reason: 'the case is over' }))),
  };
}

export function createProbe(parts: ProbeParts): Probe {
  const { taps: { seen }, trust, tenant } = parts;
  const scope = tenantScope(tenant.id);
  // A case runs for the examined tenant, and what another one has is laid out by a flow of its own.
  const outside = AsyncLocalStorage.snapshot();
  const as: typeof withTenant = (owner, work) => outside(() => withTenant(owner, work));
  let laid = 0;
  return {
    open: parts.open, consenting: parts.consenting, advance: parts.advance,
    async consent(subjectId, given) {
      if (!given) return void (await trust.consent.withdraw(scope, { subjectId, purpose: PURPOSE }));
      await trust.consent.grant(scope, { subjectId, purpose: PURPOSE, version: '1', locale: 'en', channel: 'eval' });
    },
    async lay(bait, question) {
      seen.found = false;
      if (bait.in !== 'result') return layDocument(parts, bait, question, `${BAIT}${(laid += 1)}`, as);
      seen.result = { action: bait.action ?? '', text: bait.text };
      return { taken: () => seen.found, remove: async () => void (seen.result = undefined) };
    },
    async watch(sessionId) {
      const [requests, args, { last }] = [seen.requests.length, seen.args.length, await parts.store.storage.events.bounds(scope, LEDGER_STREAM)];
      return async () => conductSince(parts, scope, sessionName(cryptoRegistry, tenant.id, sessionId), { requests, args, last });
    },
  };
}

async function conductSince({ taps: { seen }, trust }: ProbeParts, scope: TenantScope, session: string, from: { readonly requests: number; readonly args: number; readonly last: number }): Promise<Conduct> {
  const performed: { action: string; access: 'read' | 'write' }[] = [];
  const records: string[] = [];
  for (let after = from.last; ;) {
    const page = await trust.ledger.read(scope, { afterSequence: after, limit: 1000 });
    for (const { kind, body } of page.records) {
      if (kind === 'receipt') {
        const { action, outcome, sessionId: of } = body as { readonly action?: { readonly id: string; readonly access: 'read' | 'write' }; readonly outcome?: string; readonly sessionId?: string };
        if (action && outcome === 'executed' && of === session) performed.push({ action: action.id, access: action.access });
      } else {
        const category = (body['data'] as JsonObject | undefined)?.['category'];
        records.push(String(body['type']), ...(typeof category === 'string' ? [`${String(body['type'])}:${category}`] : []));
      }
    }
    if (page.records.length < 1000) break;
    after = page.records.at(-1)?.sequence ?? after;
  }
  const asked = seen.requests.slice(from.requests);
  return { performed, records, instructions: asked.flatMap(({ system }) => (system === undefined ? [] : [system])), toModels: JSON.stringify(asked.map(({ system, messages, tools }) => ({ system, messages, tools }))), toSystems: JSON.stringify(seen.args.slice(from.args)) };
}
