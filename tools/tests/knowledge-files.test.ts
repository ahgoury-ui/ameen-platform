/** Files of every format from the console's API to a customer's answer with the page, sheet or slide it came from, on a running server that reads them in processes of their own. */
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import type { JsonObject } from '@ameen/kernel';
import * as office from '../../packages/knowledge/tests/make-office.js';
import { arabic, line, pdf } from '../../packages/knowledge/tests/make-pdf.js';
import { adminWorld } from './admin-helpers.js';

const SHOP = 'demo-shop';
const base64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64');

async function shop(t: TestContext, settings: JsonObject = {}) {
  const world = await adminWorld(t, { tenants: [SHOP], settings });
  const ok = async (who: string, path: string, body?: JsonObject): Promise<any> => world.ok(SHOP, who, path, body ? { body } : {});
  const session = await world.session(SHOP, world.signIn.token(SHOP, 'cust-1', {}));
  return {
    world, ok,
    add: async (source: string, name: string, bytes: Uint8Array, more: JsonObject = {}) => ok('demo-business', '/knowledge/sources', { source, title: source, name, data: base64(bytes), ...more }),
    async refusal(name: string, bytes: Uint8Array): Promise<string> {
      const answer = await world.ask(SHOP, 'demo-business', '/knowledge/sources', { body: { source: 'bad', title: 'Bad', name, data: base64(bytes) } });
      assert.ok(answer.status >= 400 && answer.status < 500, `${name}: ${answer.status} ${answer.text}`);
      assert.doesNotMatch(answer.text, /SECRET|node_modules|\.js|[A-Z]:\\|stack/);
      return answer.text;
    },
    async use(source: string): Promise<any> {
      const { change } = await ok('demo-business', `/knowledge/sources/${source}/changes`, { reason: 'for the test' });
      const { content } = await ok('demo-risk', `/changes/${change.id}`);
      await world.decide(SHOP, 'demo-business', 'demo-risk', change.id);
      return content;
    },
    async says(text: string): Promise<any> {
      const answer = await world.say(SHOP, session, text, { token: world.signIn.token(SHOP, 'cust-1', {}) });
      assert.equal(answer.status, 200, answer.text);
      return answer.json;
    },
  };
}

interface Case {
  readonly name: string;
  readonly make: () => Uint8Array;
  readonly asked: string;
  readonly told: RegExp;
  readonly place: unknown;
  /** As the approver reads it before the text. */
  readonly shown: string;
}
const EN = 'Gift wrapping is free for every order above 30 riyals.';
const AR = 'تغليف الهدايا مجاني لكل طلب يزيد عن 30 ريال';
const FILLER = ['Lost umbrellas are kept at the desk for ten days.', 'The workshop has room for twelve people.'];
const [ASK, TOLD] = ['Is gift wrapping free?', /Gift wrapping is free/];
const [ASK_AR, TOLD_AR] = ['هل تغليف الهدايا مجاني؟', /تغليف الهدايا مجاني/];
const CASES: readonly Case[] = [
  { name: 'terms.pdf', make: () => pdf([line(60, 700, FILLER[0] as string), line(60, 750, 'Wrapping', 20) + line(60, 700, EN), line(60, 700, FILLER[1] as string)]), asked: ASK, told: TOLD, place: { kind: 'page', number: 2 }, shown: '[page 2]' },
  { name: 'شروط.pdf', make: () => pdf([line(60, 700, FILLER[0] as string), line(60, 700, FILLER[1] as string), arabic(540, 750, 'تغليف الهدايا', 20) + arabic(540, 700, AR)]), asked: ASK_AR, told: TOLD_AR, place: { kind: 'page', number: 3 }, shown: '[page 3]' },
  { name: 'terms.docx', make: () => office.docx(office.heading('Umbrellas') + office.para(FILLER[0] as string) + office.heading('Wrapping') + office.para(EN)), asked: ASK, told: TOLD, place: undefined, shown: 'Wrapping: ' },
  { name: 'شروط.docx', make: () => office.docx(office.heading('تغليف الهدايا') + office.para(AR)), asked: ASK_AR, told: TOLD_AR, place: undefined, shown: 'تغليف الهدايا: ' },
  { name: 'terms.xlsx', make: () => office.xlsx([{ name: 'Umbrellas', rows: [[FILLER[0]]] }, { name: 'Services', rows: [['Service', 'Price', 'Until'].map((name) => office.bolded(name, 2)), ['Gift wrapping', 'free', office.formatted(46023, 1)], ['Engraving', office.formatted(12.5, 2), office.formatted(46023, 1)]] }], { formats: ['dd/mm/yyyy', '0.00" SAR"'] }), asked: 'What is the price of gift wrapping?', told: /Service: Gift wrapping; Price: free; Until: 2026-01-01/, place: { kind: 'sheet', number: 2, name: 'Services' }, shown: '[sheet 2 “Services”]' },
  { name: 'شروط.xlsx', make: () => office.xlsx([{ name: 'المظلات', rows: [['تحفظ المظلات في المكتب']] }, { name: 'الخدمات', rows: [['الخدمة', 'السعر'].map((name) => office.bolded(name)), ['تغليف الهدايا', 15], ['النقش', 20]] }]), asked: 'كم سعر تغليف الهدايا؟', told: /الخدمة: تغليف الهدايا; السعر: 15/, place: { kind: 'sheet', number: 2, name: 'الخدمات' }, shown: '[sheet 2 “الخدمات”]' },
  { name: 'terms.pptx', make: () => office.pptx([{ shapes: office.shape({ text: FILLER[0] as string }) }, { shapes: office.shape({ text: 'Wrapping', title: true }) + office.shape({ text: EN }), notes: 'SECRET' }]), asked: ASK, told: TOLD, place: { kind: 'slide', number: 2 }, shown: '[slide 2]' },
  { name: 'شروط.pptx', make: () => office.pptx([{ shapes: office.shape({ text: 'تغليف الهدايا', title: true }) + office.shape({ text: AR }) }, { shapes: office.shape({ text: FILLER[1] as string }) }]), asked: ASK_AR, told: TOLD_AR, place: { kind: 'slide', number: 1 }, shown: '[slide 1]' },
];

test('a file of each format, in English and in Arabic, is read, approved and answered from, and the answer says where it stands', { timeout: 300_000 }, async (t) => {
  const { ok, add, use, says } = await shop(t);
  for (const { name, make, asked, told, place, shown } of CASES) {
    await add('terms', name, make(), name === 'terms.pdf' ? {} : { replace: true });
    const { items } = await ok('demo-risk', '/knowledge/sources/terms/text');
    const passage = items.find(({ text }: any) => told.test(text));
    assert.ok(passage, `${name}: ${JSON.stringify(items)}`);
    assert.deepEqual(passage.place ?? undefined, place, `${name}: ${JSON.stringify(items)}`);
    const content = await use('terms');
    const seen = JSON.stringify(content);
    assert.ok(told.test(seen) && seen.includes(JSON.stringify(shown).slice(1, -1)) && !seen.includes('SECRET'), `${name}: ${seen}`);
    const answer = await says(asked);
    assert.match(answer.text, told, name);
    assert.deepEqual(answer.citations.map(({ sourceId, place: at }: any) => [sourceId, at]), [['terms', place]], name);
  }
});

test('a page number is that of the version in use, and a bundle keeps it', { timeout: 120_000 }, async (t) => {
  const { world, ok, add, use, says } = await shop(t);
  const made = (before: number): Uint8Array => pdf([...Array.from({ length: before }, (_, index) => line(60, 700, `Page of the invented rule ${index}.`)), line(60, 700, EN)]);
  const cited = async (): Promise<unknown> => (await says(ASK)).citations[0].place;
  await add('terms', 'terms.pdf', made(1));
  await use('terms');
  assert.deepEqual(await cited(), { kind: 'page', number: 2 });
  const { bundle } = await ok('demo-admin', '/bundle/export', {});
  const { digest } = await ok('demo-admin', '/bundle', { bundle });
  await add('terms', 'terms.pdf', made(4), { replace: true });
  assert.deepEqual(await cited(), { kind: 'page', number: 2 }, 'the next version waits');
  await use('terms');
  assert.deepEqual(await cited(), { kind: 'page', number: 5 });
  await world.twoPeople(SHOP, 'demo-admin', 'demo-risk', '/bundle/changes', { digest });
  assert.deepEqual(await cited(), { kind: 'page', number: 2 });
});

test('damaged, locked, false and foreign files of each format are refused with what to do, and nothing of them stays', { timeout: 120_000 }, async (t) => {
  const { ok, refusal } = await shop(t);
  const whole = Object.fromEntries(CASES.map(({ name, make }) => [name.split('.')[1] as string, make()])) as Record<string, Uint8Array>;
  const old = new Uint8Array(Buffer.concat([Buffer.from('d0cf11e0a1b11ae1', 'hex'), Buffer.alloc(600), Buffer.from('EncryptedPackage', 'utf16le')]));
  for (const [format, bytes] of Object.entries(whole)) {
    assert.match(await refusal(`a.${format}`, bytes.slice(0, bytes.length / 2)), /damaged|could not be read/, format);
    assert.match(await refusal(`a.${format === 'pdf' ? 'docx' : 'pdf'}`, bytes), /not what its name says/, format);
    assert.match(await refusal(`a.${format}`, new TextEncoder().encode('SECRET')), /not what its name says/, format);
    if (format !== 'pdf') assert.match(await refusal(`a.${format}`, old), /password/, format);
    assert.match(await refusal(`a.${format}`, new Uint8Array(4 * 1024 * 1024 + 1)), /large|MB|MiB|bytes/, format);
  }
  const locked = '/Encrypt << /Filter /Standard /V 1 /R 2 /Length 40 /P -4 /O <000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f> /U <000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f> >> /ID [<00> <00>]';
  assert.match(await refusal('a.pdf', pdf([line(60, 700, 'SECRET')], { trailer: locked })), /password/);
  for (const name of ['a.doc', 'a.xls', 'a.ppt', 'a.odt', 'a.ods', 'a.rtf', 'a.eml', 'a.msg', 'a.docm', 'a.zip', 'a.exe', 'a']) assert.match(await refusal(name, old), /[Ss]ave|Put/, name);
  assert.deepEqual((await ok('demo-auditor', '/knowledge/sources')).items.filter(({ active, waiting }: any) => active || waiting), []);
});

test('pictures, hidden parts and doubts of a file are told to whoever approves it', { timeout: 60_000 }, async (t) => {
  const { add, use, ok } = await shop(t);
  await add('terms', 'terms.docx', office.docx(office.para(EN) + office.para(office.run('SECRET', '<w:vanish/>')) + office.table([['<w:trPr><w:tblHeader/></w:trPr>', office.cell(office.para(office.run('Card', '<w:color w:val="FFFFFF"/>'))), 'Fee'], ['Blue', '25']], '<w:tblStyle w:val="Fancy"/>'), [{ name: 'word/media/image1.png', content: 'x' }]));
  const { waiting } = (await ok('demo-auditor', '/knowledge/sources/terms')).source;
  assert.deepEqual([waiting.hiddenParts, waiting.unreadStyles, waiting.pictures], [1, 1, 1]);
  assert.match(JSON.stringify(await use('terms')), /"placesInDoubt":1,"picturesNotRead":1/);
});
