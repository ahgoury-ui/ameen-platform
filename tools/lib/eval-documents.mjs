/** The documents of an evaluation set in a tenant's knowledge, put into use as two people do, and what the offline model's vectors are worth on them. */
import { KNOWLEDGE_QUEUE } from '@ameen/knowledge';

/** @typedef {Awaited<ReturnType<typeof import('./runtime-world.mjs').createRuntimeWorld>>} World */
/** @typedef {import('@ameen/kernel').TenantScope} TenantScope */

/** @param {string} id @returns {import('@ameen/kernel').ActorRef} */
const staff = (id) => ({ kind: 'staff', id });

/**
 * @param {World} world
 * @param {TenantScope} scope
 * @param {readonly import('@ameen/packs').EvalDocument[]} documents
 */
export async function putInUse({ knowledge, store }, scope, documents) {
  for (const { id, title, locale, text, labels = [] } of documents) {
    await knowledge.library.add(scope, { id, terms: { title, locale, labels: [...labels], expiresAt: null, origin: { kind: 'file', name: `${id}.md` } }, content: text, replace: false, by: staff('alice') });
    await knowledge.library.use(scope, await knowledge.library.proposal(scope, id), staff('bob'));
  }
  for (;;) {
    const jobs = await store.storage.jobs.lease(scope, KNOWLEDGE_QUEUE, { workerId: 'evals', leaseMs: 60_000, limit: 10 });
    if (jobs.length === 0) return;
    for (const job of jobs) await knowledge.handle(scope, job);
  }
}

/** @param {readonly number[]} a @param {readonly number[]} b */
const cosine = (a, b) => a.reduce((sum, value, index) => sum + value * (b[index] ?? 0), 0) / (Math.hypot(...a) * Math.hypot(...b) || 1);

/**
 * How often the nearest vector alone is that of the right passage.
 * @param {World} world
 * @param {TenantScope} scope
 * @param {import('@ameen/evals').EvalSet} set
 */
export async function nearestByOfflineVectors({ knowledge, models }, scope, { cases }) {
  const passages = [];
  for (const { id, active } of await knowledge.library.parts.shelf.all(scope)) {
    const content = active && await knowledge.library.parts.shelf.read(scope, id, active.id);
    for (const { text } of content?.passages ?? []) passages.push({ source: id, text });
  }
  /** @param {readonly string[]} texts */
  const embed = async (texts) => (await models.model.embed(scope, { texts, timeoutMs: 5000 })).vectors;
  const vectors = await embed(passages.map(({ text }) => text));
  let [right, total] = [0, 0];
  for (const one of cases) {
    const { query, finds } = /** @type {import('@ameen/evals').RetrievalCase} */ (one);
    if (!finds) continue;
    total += 1;
    const [asked = []] = await embed([query]);
    const scores = vectors.map((vector) => cosine(asked, vector));
    const best = passages[scores.indexOf(Math.max(...scores))];
    if (best?.source === finds.source && best.text.includes(finds.contains)) right += 1;
  }
  return { right, total };
}

/**
 * The questions of a set put to the whole engine, as a customer does: how many it answers from the
 * right document, and which it takes for a request to one of the pack's actions before it looks there.
 * @param {World} world
 * @param {TenantScope} scope
 * @param {import('@ameen/evals').EvalSet} set
 */
export async function askedOfEngine({ runtime, clock }, scope, { cases }) {
  let [right, total, count] = [0, 0, 0];
  /** @type {string[]} */
  const elsewhere = [];
  for (const one of cases) {
    const { id, query, locale = 'en', finds } = /** @type {import('@ameen/evals').RetrievalCase} */ (one);
    if (!finds) continue;
    total += 1;
    const { turnId, text, citations } = await runtime.run(scope, { tenantId: /** @type {import('@ameen/kernel').TenantId} */ (scope.tenantId), sessionId: `asked-${(count += 1)}`, customer: { id: 'cust-7', authLevel: 'step_up' }, channel: { kind: 'eval' }, locale, input: { kind: 'text', text: query }, receivedAt: new Date(clock.now()).toISOString() });
    if (citations.some(({ sourceId }) => sourceId === finds.source) && text.includes(finds.contains)) right += 1;
    else if ((await runtime.trace(scope, `asked-${count}`, turnId))?.routes.some(({ action }) => action !== undefined)) elsewhere.push(id);
  }
  return { right, total, elsewhere };
}
