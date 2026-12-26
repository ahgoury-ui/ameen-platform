/** A knowledge module over a store, with a clock that is moved by hand, a model that is counted and addresses that are made up. */
import { createManualClock, tenantScope, type ActorRef, type AuditEntry, type EmbeddingRequest, type LeasedJob, type StoragePort, type TenantScope } from '@ameen/kernel';
import { MemoryStore } from '@ameen/store';
import { KNOWLEDGE_QUEUE, createKnowledge, type Knowledge, type KnowledgeFetcher, type KnowledgeOptions } from '@ameen/knowledge';

export const MAKER: ActorRef = { kind: 'staff', id: 'maker' };
export const CHECKER: ActorRef = { kind: 'staff', id: 'checker' };
export const START = Date.parse('2027-01-10T08:00:00.000Z');

export interface Kit {
  readonly knowledge: Knowledge;
  readonly storage: StoragePort;
  readonly clock: ReturnType<typeof createManualClock>;
  readonly entries: { readonly tenant: string; readonly entry: AuditEntry }[];
  readonly embedded: { readonly tenant: string; readonly texts: readonly string[] }[];
  readonly model: { name: string; refuse: string | undefined };
  readonly pages: Map<string, { status?: number; type?: string; body: string | Uint8Array } | Error>;
  readonly asked: string[];
  run(scope: TenantScope): Promise<number>;
  /** Adds a file and puts it to use, as two people do. */
  source(scope: TenantScope, id: string, text: string, more?: { labels?: string[]; title?: string; name?: string; expiresAt?: string | null; locale?: string }): Promise<void>;
  texts(scope: TenantScope, text: string, labels?: readonly string[], locale?: string): Promise<string[]>;
}

/** Words that mean the same get the same direction, so that nearness is not only words over again. */
const SAME: Readonly<Record<string, string>> = { feline: 'cat', kitten: 'cat', automobile: 'car', vehicle: 'car' };
export function vectorOf(text: string): number[] {
  const vector = new Array<number>(64).fill(0);
  for (const word of text.toLowerCase().match(/\p{L}+/gu) ?? ['-']) {
    let hash = 7;
    for (const sign of SAME[word] ?? word) hash = (hash * 31 + (sign.codePointAt(0) as number)) % 9973;
    vector[hash % 64] = (vector[hash % 64] as number) + 1;
  }
  return vector;
}

export const T = (id: string): TenantScope => tenantScope(id);
export const fileTerms = (over: Partial<{ title: string; locale: string; labels: string[]; expiresAt: string | null; name: string }> = {}) =>
  ({ title: over.title ?? 'Notes', locale: over.locale ?? 'en', labels: over.labels ?? [], expiresAt: over.expiresAt ?? null, origin: { kind: 'file', name: over.name ?? 'notes.md' } });
export const urlTerms = (url: string, over: Partial<{ title: string; labels: string[]; expiresAt: string | null; refreshHours: number | null; onChange: string }> = {}) =>
  ({ title: over.title ?? 'Page', locale: 'en', labels: over.labels ?? [], expiresAt: over.expiresAt ?? null, origin: { kind: 'url', url, refreshHours: over.refreshHours ?? null, onChange: over.onChange ?? 'review' } });

export function kit(options: Partial<KnowledgeOptions> = {}, shared: { storage?: StoragePort } = {}): Kit {
  const clock = createManualClock(START);
  const storage = shared.storage ?? new MemoryStore({ clock }).storage;
  const [entries, embedded, asked]: [Kit['entries'], Kit['embedded'], string[]] = [[], [], []];
  const model: Kit['model'] = { name: 'test-model', refuse: undefined };
  const pages: Kit['pages'] = new Map();
  const embed = async (scope: TenantScope, { texts }: EmbeddingRequest) => {
    embedded.push({ tenant: scope.tenantId, texts });
    if (model.refuse !== undefined) throw Object.assign(new Error('refused'), { code: model.refuse });
    return { vectors: texts.map(vectorOf), usage: { inputTokens: 1, outputTokens: 0 }, route: { providerRef: 'test', modelRef: model.name, region: 'local' } } as never;
  };
  const fetcher: KnowledgeFetcher = async (_scope, url) => {
    asked.push(url);
    const page = pages.get(url);
    if (page instanceof Error) throw page;
    if (!page) return { status: 404, contentType: 'text/html', body: new Uint8Array() };
    return { status: page.status ?? 200, contentType: page.type ?? 'text/html; charset=utf-8', body: typeof page.body === 'string' ? new TextEncoder().encode(page.body) : page.body };
  };
  const knowledge = createKnowledge({ storage, clock, model: { embed }, ledger: { append: async (scope, entry) => (entries.push({ tenant: scope.tenantId, entry }), {} as never) }, fetcher, ...options });
  const run = async (scope: TenantScope): Promise<number> => {
    let done = 0;
    for (;;) {
      const jobs: readonly LeasedJob[] = await storage.jobs.lease(scope, KNOWLEDGE_QUEUE, { workerId: 'test', leaseMs: 60_000, limit: 10 });
      if (jobs.length === 0) return done;
      for (const job of jobs) await knowledge.handle(scope, job);
      done += jobs.length;
    }
  };
  return {
    knowledge, storage, clock, entries, embedded, model, pages, asked, run,
    async source(scope, id, content, more = {}) {
      const known = (await knowledge.library.parts.shelf.get(scope, id))?.record;
      await knowledge.library.add(scope, { id, terms: fileTerms(more), content, replace: known !== undefined && known.state !== 'withdrawn', by: MAKER });
      await knowledge.library.use(scope, await knowledge.library.proposal(scope, id), CHECKER);
      await run(scope);
    },
    texts: async (scope, text, labels = [], locale = 'en') => (await knowledge.retrieve(scope, { text, locale, topK: 5, accessLabels: labels })).map((passage) => passage.text),
  };
}

export const reasonIs = (reason: string) => (error: unknown): boolean => (error as { details?: { reason?: string } }).details?.reason === reason;
