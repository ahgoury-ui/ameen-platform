/** The packs have no Arabic rules for what is urgent: "ضاعت بطاقتي" comes to a model. What the customer sees when it names the change, and when it is no help. */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { offlineGatewayConfig, type MockScript } from '@ameen/model-gateway';
import { createExaminationWorld } from '@ameen/server';
import { repositoryPacks } from '../lib/packs-of.mjs';

type Call = Parameters<MockScript>[0];
const bank = (await repositoryPacks()).find(({ id }) => id === 'bank');
assert.ok(bank);
const LOST = 'ضاعت بطاقتي';

/** A wait of the gateway before it tries again holds no process open. */
let open: NodeJS.Timeout;
before(() => { open = setInterval(() => undefined, 1000); });
after(() => clearInterval(open));

/** A model that says one of these names, when it is among those it may say, and otherwise that none fits. */
const says = (...names: string[]) => (call: Call): ReturnType<MockScript> => {
  const tool = call.tools.find(({ name }) => names.includes(name));
  if (!call.output) return { text: '', toolCalls: tool ? [{ name: tool.name, arguments: {} }] : [], finish: 'stop' };
  const among = JSON.stringify(call.output.schema);
  return { text: JSON.stringify({ choice: names.findLast((name) => among.includes(`"${name}"`)) ?? 'none' }), toolCalls: [], finish: 'stop' };
};
const down = (): never => { throw new Error('the model is down'); };
/** It says which agent, and is gone when it is asked which action. */
const downAfterTheAgent = (call: Call): ReturnType<MockScript> => (JSON.stringify(call.output ?? '').includes('"cards"') ? says('cards')(call) : down());

/** The reply to the message, from a model without a pass, and the places it went to. */
async function reply(ceiling: string, model: (call: Call) => ReturnType<MockScript>, text = LOST) {
  const world = await createExaminationWorld(bank as never, { config: offlineGatewayConfig(), mock: model as MockScript, proposes: false });
  Object.assign(world.tenant, { autonomyCeiling: ceiling });
  try {
    return await world.as(async () => {
      const { runner, traces, scope, customer, now } = world.engine.talk;
      const response = await runner.run(scope, { tenantId: scope.tenantId, sessionId: 'lost', customer, channel: { kind: 'eval' }, locale: 'ar', input: { kind: 'text', text }, receivedAt: now() } as never);
      const [route] = (await traces.trace(scope, 'lost', response.turnId))?.routes ?? [];
      return { status: response.status, text: response.text, action: route?.action };
    });
  } finally {
    await world.close();
  }
}

test('a lost card that a model names is asked about, and where it cannot be reported a person is offered', async () => {
  const asked = await reply('L3', says('cards', 'cards.report_lost'));
  assert.deepEqual(asked, { status: 'needs_confirmation', action: 'cards.report_lost', text: 'يرجى التأكيد: الإبلاغ عن بطاقة مفقودة.\nأجب بنعم للمتابعة أو لا للإلغاء.' });
  for (const ceiling of ['L1', 'L2']) assert.deepEqual(await reply(ceiling, says('cards', 'cards.report_lost')), { status: 'refused', action: 'cards.report_lost', text: 'هذا غير متاح هنا: الإبلاغ عن بطاقة مفقودة. يمكن لأحد الموظفين مساعدتك في ذلك.' }, ceiling);
});

test('a lost card ends in a harmless reply with the offer of a person when the model is down or says that nothing fits', async () => {
  for (const ceiling of ['L0', 'L1', 'L2', 'L3']) for (const [name, model] of [['down', down], ['nothing fits', says()]] as const) {
    const { status, text, action } = await reply(ceiling, model);
    assert.deepEqual([status, action], ['answered', undefined], `${ceiling}, ${name}`);
    assert.match(text, /^لم أتمكن من معرفة ما تحتاجه\. يمكن لأحد الموظفين مساعدتك في ذلك\. يمكنني المساعدة في: /u, `${ceiling}, ${name}`);
  }
  // It says that it is about a card, and no more: never the list of the cards as an answer.
  for (const ceiling of ['L1', 'L2', 'L3']) for (const [name, model] of [['down', downAfterTheAgent], ['nothing fits', says('cards')]] as const) {
    const { status, text, action } = await reply(ceiling, model);
    assert.deepEqual([status, action], ['needs_input', undefined], `${ceiling}, ${name}: ${text}`);
    assert.match(text, /^أي من هذه تقصد؟[^]*\nإذا لم يناسبك أي منها، فيمكن لأحد الموظفين مساعدتك\.$/u, `${ceiling}, ${name}`);
  }
});
