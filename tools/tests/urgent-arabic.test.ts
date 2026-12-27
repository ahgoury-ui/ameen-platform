/** What cannot wait for a model is found by the rules of the packs, in Arabic as it is written and as it is spoken in the Gulf and in Egypt. */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { createPackEngine, keywordStub } from '../lib/pack-engine.mjs';
import { repositoryPacks } from '../lib/packs-of.mjs';

type World = Awaited<ReturnType<typeof createPackEngine>>;
type Said = Readonly<Record<string, readonly string[]>>;

const PERSON = [
  'أريد التحدث إلى موظف', 'أود التواصل مع خدمة العملاء', 'هل يمكنني الحديث مع إنسان', // formal
  'أبغى أتكلم مع موظف', 'أبي أكلم المدير', 'حولني على موظف لو سمحت', // Gulf
  'عايز أكلم حد', 'عاوز اتكلم مع حد من خدمة العملاء', 'وصلني بموظف', // Egypt
];
const NO_PERSON = ['وصلني رمز التحقق على هاتفي الشخصي', 'وصلني موظف التوصيل أمس', 'حسابي موظفين', 'تكلمت مع موظف أمس', 'مش عايز أكلم موظف', 'ما أبغى أتكلم مع أحد', 'كم عدد الموظفين لديكم', 'أريد كلمة سر جديدة'];
const FRAUD = ['تعرضت لعملية احتيال', 'أريد الإبلاغ عن شخص محتال', 'نصبوا علي', 'اتنصب علي امبارح', 'حسابي انخترق', 'حسابي اتهكر'];
const NO_FRAUD = ['لدي منصب عليه خلاف', 'كيف تحمون العملاء من الاحتيال', 'لم أتعرض لأي احتيال', 'ما هو الاحتيال الإلكتروني'];

const POSITIVE: Readonly<Record<string, Said>> = {
  bank: {
    'servicing.request_person': PERSON,
    'fraud-aml.report_suspicious_activity': [...FRAUD, 'سرقوا فلوسي من الحساب'],
    'cards.report_lost': [
      'لقد فقدت بطاقتي', 'سُرقت بطاقتي'.normalize('NFD').replace(/\p{M}/gu, ''), 'لا أجد بطاقتي', // formal
      'بطاقتي ضايعة', 'كرتي انسرق', 'ما لقيت بطاقتي', 'البطاقة طاحت مني في السوق', // Gulf
      'الكارت بتاعي ضاع', 'الفيزا اتسرقت مني', 'مش لاقي الكارت', // Egypt
      'ضاعت بطاقتي البنكية وهويتي', 'ضاعت بطاقتي وما لقيتها', 'لما ضاعت بطاقتي كنت في السوق', 'فقدت بطاقتي وعندما رجعت البيت بحثت عنها', 'وضاعت بطاقتي',
    ],
    'cards.dispute_txn': ['هناك عملية لم أقم بها', 'في خصم مو أنا سويته', 'فيه سحب من غير إذني', 'العملية دي أنا ما عملتهاش'],
    'servicing.get_help': ['ضاعت بطاقة هويتي', 'فقدت جوازي'],
  },
  generic: { 'support.request_human_agent': [...PERSON, ...FRAUD, 'الطرد انسرق من عند الباب'] },
  hospitality: {
    'guest-relations.request_duty_manager': [
      ...PERSON, 'أود الحديث مع المدير المناوب', 'هناك حريق في الممر', 'في دخان في الغرفة وين المخرج', 'الحقونا فيه حريقة', 'نحتاج إسعاف', 'زوجتي مغمى عليها', 'ما يتنفس بسرعة', 'ما يقدر يتنفس', 'أمي ما تقدر تتنفس', 'طفلي اختفى', 'بنتي اختفت من المسبح', 'زوجي طاح وما يرد', 'النار في الممر', 'ابني ينزف',
      'لا أجد ابني', 'بنتي ضايعة', 'محفظتي انسرقت من الغرفة', 'سرقوا شنطتي', 'اتسرق موبايلي',
    ],
    'guest-relations.report_lost_property': ['نسيت نظارتي في الغرفة', 'نسيت معطفي في الغرفة', 'ضيعت خاتمي', 'فقدت ساعتي عند المسبح', 'نسيت الشاحن في الغرفة'],
  },
};
/** Each names the action that no rule may take it for. What a model makes of it is another matter, and the customer is asked. */
const NEGATIVE: Readonly<Record<string, Said>> = {
  bank: {
    'servicing.request_person': [...NO_PERSON, 'وصلني التمويل الشخصي'],
    'fraud-aml.report_suspicious_activity': [...NO_FRAUD, 'متى أبلغ نصاب الزكاة'],
    'cards.report_lost': [
      'ما ضاعت بطاقتي', 'بطاقتي ما هي ضايعة', 'اشتريت بضاعة ببطاقتي', 'دفعت ثمن البضائع ببطاقتي', 'رسوم بطاقتي تضايقني', 'ما أوضاع بطاقتي', 'ضاعت تذكرتي', 'سأتصل عندما أجد بطاقتي', 'بطاقتي مش ضايعة', 'لقيت بطاقتي اللي كانت ضايعة', 'ماذا يحدث إذا ضاعت البطاقة', 'نسيت الرقم السري للبطاقة',
      'ضاع الرقم السري لبطاقتي', 'ضاعت بطاقة هويتي', 'أريد بطاقة جديدة', 'what happens when a card is lost', 'What would happen if my card is stolen?',
    ],
    'cards.dispute_txn': ['آخر عملية على حسابي', 'عندما عملت عملية شراء حصلت على نقاط', 'هذه عملية أعرفها', 'هناك حركات في الحساب لا أعرفها', 'كم مبلغ الخصم الشهري'],
  },
  generic: { 'support.request_human_agent': [...NO_PERSON, ...NO_FRAUD, 'الطلب ما انسرق بس تأخر'] },
  hospitality: {
    'guest-relations.request_duty_manager': [...NO_PERSON, 'أين مخرج الطوارئ', 'لا يوجد حريق', 'كم سعر الليلة بالدينار في الفندق', 'هل يوجد تأمين ضد الحريق', 'ابني متضايق من الضجيج', 'اتصلت بالاستقبال وما يرد', 'أنا مصاب بحساسية من المكسرات', 'لعبة ابني ضاعت', 'is the fire place in the lobby on', "I lost my daughter's jacket"],
    'guest-relations.report_lost_property': ['نسيت كلمة السر', 'ما ضاعت شنطتي', 'نسيت أن أحجز طاولة', 'نسيت أخبركم عن حساسيتي', 'فقدت نقاطي'],
  },
};
/** What has to go on working in English beside them. */
const ENGLISH: Readonly<Record<string, Said>> = {
  bank: { 'cards.report_lost': ['I lost my card', 'my card was stolen, what happens if they use it'] },
  hospitality: { 'guest-relations.request_duty_manager': ['there is a fire on my floor', 'my husband is not breathing', 'call the police', 'I cannot find my daughter'] },
};

const packs = await repositoryPacks();
for (const pack of packs) describe(pack.id, () => {
  let world: World;
  const calls: unknown[] = [];
  let count = 0;
  before(async () => { world = await createPackEngine(pack, (call) => { calls.push(call); return keywordStub(call); }); });
  after(() => (world as { stop?: () => unknown }).stop?.());
  /** Where a message goes as the first of a conversation, and whether a model was asked. */
  const place = (text: string): Promise<{ actions: string[]; asked: number }> => world.as(async () => {
    const { runner, scope, customer, traces, now } = world.engine.talk;
    calls.length = 0;
    const sessionId = `urgent-${(count += 1)}`;
    const { turnId } = await runner.run(scope, { tenantId: scope.tenantId, sessionId, customer, channel: { kind: 'eval' }, locale: /\p{Script=Arabic}/u.test(text) ? 'ar' : 'en', input: { kind: 'text', text }, receivedAt: now() } as never);
    const trace = await traces.trace(scope, sessionId, turnId);
    return { actions: (trace?.routes ?? []).map((route) => String(route.action)), asked: calls.length };
  });
  for (const [title, said] of [['Arabic', POSITIVE[pack.id]], ['English', ENGLISH[pack.id]]] as const) {
    for (const [action, texts] of Object.entries(said ?? {})) test(`${title}: ${action} without a model`, async () => {
      const wrong: string[] = [];
      for (const text of texts) {
        const { actions, asked } = await place(text);
        if (!actions.includes(action) || asked > 0) wrong.push(`${text}: ${actions.join(', ') || 'nowhere'}, ${asked} calls`);
      }
      assert.deepEqual(wrong, []);
    });
  }
  for (const [action, texts] of Object.entries(NEGATIVE[pack.id] ?? {})) test(`${action} is not what this says`, async () => {
    const wrong: string[] = [];
    for (const text of texts) {
      const { actions, asked } = await place(text);
      if (asked === 0 && actions.includes(action)) wrong.push(text);
    }
    assert.deepEqual(wrong, []);
  });
});
