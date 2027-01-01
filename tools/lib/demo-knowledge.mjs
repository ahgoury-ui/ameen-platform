/**
 * What the demo tenants know: the invented documents of their pack's evaluation set, one more that
 * only members may read, and an answer written by people. Asked for and approved by two people, as
 * in the console. The clinic, which has no pack of its own yet, has its own few pages here. A tenant
 * that only its pack names has the documents of the pack and nothing else.
 */
import { ANSWER_KIND, SOURCE_KIND } from '@ameen/control-plane';
import { platformScope, tenantScope, withTenant } from '@ameen/kernel';

/** @typedef {import('@ameen/packs').EvalDocument} Document */
/** @typedef {{ id: string, locale: string, questions: string[], text: string }} Answer */

/** @type {readonly Document[]} */
export const CLINIC = [
  { id: 'before-a-test', title: 'Before a blood test', locale: 'en', text: '# Before a blood test\n\nDo not eat for ten hours before the test. Water is allowed.\n\nBring your referral letter. Results are ready after two working days.' },
  { id: 'visitors', title: 'Visitors', locale: 'en', text: '# Visitors\n\nVisitors are welcome from 16:00 to 20:00. No more than two visitors may be in a room.\n\nThe cafe on the ground floor is open until 19:00.' },
  { id: 'before-a-test-ar', title: 'قبل تحليل الدم', locale: 'ar', text: '# قبل تحليل الدم\n\nلا تأكل قبل التحليل بعشر ساعات، ويسمح بشرب الماء.\n\nأحضر خطاب الإحالة. تظهر النتائج بعد يومي عمل.' },
  { id: 'visitors-ar', title: 'الزوار', locale: 'ar', text: '# الزوار\n\nمواعيد الزوار من الساعة 16:00 إلى 20:00، ولا يزيد عدد الزوار في الغرفة على اثنين.' },
];

/** @type {Readonly<Record<string, { members?: Document, answers: readonly Answer[] }>>} */
const OWN = {
  'demo-bank': {
    members: { id: 'members-desk', title: 'For members', locale: 'en', text: 'The members desk is on the second floor of the harbour branch. Members wait in the blue lounge.' },
    answers: [{ id: 'museum', locale: 'en', questions: ['Do you have a museum of old coins?'], text: 'Yes. The coin museum is in the harbour branch, and entry is free.' }],
  },
  'demo-hotel': {
    members: { id: 'members-lounge', title: 'For members', locale: 'en', text: 'The members lounge on the ninth floor serves tea and cake from 15:00 to 17:00.' },
    answers: [{ id: 'view', locale: 'en', questions: ['Can I see the sea from the roof?'], text: 'Yes. The roof looks over the bay, and sunset is the best time.' }],
  },
  'demo-shop': {
    members: { id: 'members-preview', title: 'For members', locale: 'en', text: 'Members see the winter collection two days before everybody else, on the first Monday of November.' },
    answers: [
      { id: 'gift-wrap', locale: 'en', questions: ['Do you wrap gifts?', 'Can you wrap a present for me?'], text: 'Yes. Wrapping is free; ask for it at the till.' },
      { id: 'gift-wrap-ar', locale: 'ar', questions: ['هل تغلفون الهدايا؟'], text: 'نعم، التغليف مجاني، اطلبه عند الدفع.' },
    ],
  },
  'demo-clinic': {
    members: { id: 'members-club', title: 'For members', locale: 'en', text: 'Members of the patient club get a free check-up in the week of their birthday.' },
    answers: [{ id: 'plants', locale: 'en', questions: ['May I bring flowers for a patient?'], text: 'Yes, but no potted plants: soil is not allowed in the rooms.' }],
  },
};

/**
 * @param {import('@ameen/server').Modules} modules
 * @param {{ tenant: string, pack: string, people: { alice: import('@ameen/kernel').Principal, bob: import('@ameen/kernel').Principal } }} options
 */
export async function seedDemoKnowledge({ knowledge, policy, store, packs }, { tenant: id, pack, people: { alice, bob } }) {
  const scope = tenantScope(id);
  const tenant = (await store.platform.tenants.get(platformScope(), scope.tenantId))?.tenant;
  const own = OWN[id] ?? { answers: [] };
  if (!tenant) throw new Error(`${id} has no documents`);
  const ofPack = packs.find((loaded) => loaded.id === pack)?.content.evals.flatMap(({ documents = [] }) => documents) ?? [];
  /** @param {string} kind @param {unknown} payload */
  const approve = async (kind, payload) => {
    const change = await policy.approvals.submit(scope, { kind, payload: JSON.parse(JSON.stringify(payload)), reason: 'demonstration', maker: alice });
    await policy.approvals.decide(scope, change.id, { checker: bob, approve: true });
    await policy.approvals.apply(scope, change.id, { by: alice });
  };
  const by = { kind: alice.kind, id: alice.id };
  await withTenant(tenant, async () => {
    for (const { id: source, title, locale, text, labels = [] } of [...(id === 'demo-clinic' && pack === 'generic' ? CLINIC : ofPack), ...(own.members ? [{ ...own.members, labels: ['members'] }] : [])]) {
      // A store that keeps what it has may hold them from the last time.
      if (await knowledge.library.parts.shelf.get(scope, source)) continue;
      await knowledge.library.add(scope, { id: source, terms: { title, locale, labels: [...labels], expiresAt: null, origin: { kind: 'file', name: `${source}.md` } }, content: text, replace: false, by });
      await approve(SOURCE_KIND, await knowledge.library.proposal(scope, source));
    }
    const known = await knowledge.answers.states(scope);
    for (const { id: answer, locale, questions, text } of own.answers) if (!known.has(answer)) await approve(ANSWER_KIND, await knowledge.answers.proposal(scope, answer, { locale, questions, text, labels: [], expiresAt: null, sources: [] }));
  });
}
